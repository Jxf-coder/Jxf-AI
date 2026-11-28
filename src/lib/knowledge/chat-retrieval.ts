/**
 * /chat 检索前置：把「已确认」知识卡注入对话上下文。
 *
 * 红线：
 * - 只召回 confirmed 卡片（hybrid_search_cards 内建），不做任何写操作；
 * - 纯数据库读，embedding 由调用方在事务外算好传入（禁止在事务内等待模型）；
 * - 无命中 / 预算不足时返回 null，由调用方优雅降级为普通对话，不抛错。
 */

import type { PoolClient } from "pg";

import type { UserContext } from "@/lib/db/user-context";
import { withUserContext } from "@/lib/db/user-context";
import { FACT_FOLDERS, folderLabel } from "@/lib/knowledge/folders";

export interface ChatCitation {
  index: number;
  cardId: string;
  title: string;
  /** 标准目录 key，例如 02-cards */
  folder: string | null;
  /** 卡片正文摘要，仅用于界面展示 */
  excerpt: string;
  /** 已核对的证据原文，仅保留与卡片一致的引文 */
  quotes: string[];
}

export interface ChatKnowledgeContext {
  /** 注入 system prompt 的知识块 */
  block: string;
  /** 结构化引用：随 runs.result 下发，前端据此展示来源 */
  citations: ChatCitation[];
  chars: number;
}

/** 单轮最多注入的卡片数：聊天场景宁少勿多，避免挤占对话预算 */
const MAX_CARDS = 4;
/** 单卡正文摘要上限 */
const CARD_BODY_CHARS = 420;
/** 引用摘录上限 */
const CITATION_EXCERPT_CHARS = 120;
/** 整块注入上限：超出预算的卡片直接丢弃 */
const BLOCK_CHARS = 1800;

interface RecalledRow {
  card_id: string;
  title: string;
  body: string;
  score: number;
}

/** 改写后的检索式上限：过长会切出大量关键词模式，反而拉低排序质量 */
const RETRIEVAL_QUERY_CHARS = 400;
/** 历史问题单条截断 */
const HISTORY_QUESTION_CHARS = 100;
/** 参与改写的最大历史轮数 */
const HISTORY_TURNS = 3;

/** 追问信号：出现这些词或问题很短时，才把历史问题并入检索式 */
const FOLLOW_UP_RE =
  /(它|他|她|这个|那个|这些|那些|该|上述|上面|刚才|前面|继续|再|还有|同样|另外|区别|对比)/;

function compact(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * 多轮检索改写（不调用模型）：
 * - 独立问题原样检索，避免并入历史后引入噪音；
 * - 明显的追问（含指代词 / 很短的句子）拼上最近两轮问题，补足指代上下文。
 */
export function buildRetrievalQuery(question: string, history: readonly string[]): string {
  const current = compact(question).slice(0, RETRIEVAL_QUERY_CHARS);
  if (current.length < 2 || history.length === 0) {
    return current;
  }
  const isFollowUp = FOLLOW_UP_RE.test(current) || current.length <= 8;
  if (!isFollowUp) {
    return current;
  }
  const context = history
    .slice(0, 2)
    .map((item) => compact(item).slice(0, HISTORY_QUESTION_CHARS))
    .filter((item) => item.length > 0)
    .reverse()
    .join(" ");
  if (context.length === 0) {
    return current;
  }
  return `${context} ${current}`.slice(0, RETRIEVAL_QUERY_CHARS);
}

/**
 * 读取同一会话最近若干轮的提问，供多轮检索改写使用。
 *
 * 独立连接、独立事务（事务外），调用方随后再开受理事务；
 * RLS 只放行当前账号可读的会话，读不到就返回空数组。
 */
export async function loadThreadRetrievalHistory(
  context: UserContext,
  threadId: string,
  limit: number = HISTORY_TURNS,
): Promise<string[]> {
  const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 5);
  try {
    return await withUserContext(context, async (client) => {
      const { rows } = await client.query<{ question: string | null }>(
        `select input->>'question' as question
           from runs
          where thread_id = $1
          order by created_at desc
          limit ${safeLimit}`,
        [threadId],
      );
      return rows
        .map((row) => compact(row.question ?? ""))
        .filter((item) => item.length >= 2);
    });
  } catch {
    // 历史读取失败不影响本轮检索：退化为单轮查询
    return [];
  }
}

/**
 * 检索并组装知识块。调用方必须已在 RLS 上下文（withUserContext）内，
 * 且已具备 knowledge:read 能力。
 */
export async function retrieveChatKnowledge(
  client: PoolClient,
  question: string,
  embedding: number[] | null,
): Promise<ChatKnowledgeContext | null> {
  const query = question.trim().slice(0, 500);
  if (query.length < 2) {
    return null;
  }

  const hits = await client.query<RecalledRow>(
    "select card_id, title, body, score from app.hybrid_search_cards($1, $2::vector, $3, 60, $4::text[])",
    [query, embedding ? `[${embedding.join(",")}]` : null, MAX_CARDS, [...FACT_FOLDERS]],
  );
  if (hits.rows.length === 0) {
    return null;
  }

  const ids = hits.rows.map((row) => row.card_id);
  // 单连接串行 await：目录与证据各自一条查询，不做并发
  const meta = await client.query<{ id: string; folder_key: string }>(
    "select id, folder_key from knowledge_cards where id = any($1::uuid[])",
    [ids],
  );
  const evidence = await client.query<{ card_id: string; quote: string }>(
    `select card_id, quote
       from card_evidence
      where card_id = any($1::uuid[])
        and verified
      order by page_no nulls last, char_start`,
    [ids],
  );

  const folderById = new Map(meta.rows.map((row) => [row.id, row.folder_key]));
  const quotesByCard = new Map<string, string[]>();
  for (const row of evidence.rows) {
    const list = quotesByCard.get(row.card_id) ?? [];
    if (list.length < 2) {
      list.push(row.quote);
    }
    quotesByCard.set(row.card_id, list);
  }

  const header = "【知识库检索结果】以下是与本轮问题相关的已确认知识卡，仅作事实依据：";
  const footer =
    "引用规则：用到某条内容时在句末标注对应编号（如 [1]）；不要编造未列出的编号；若这些内容与问题无关，请忽略并据实回答。";

  const lines: string[] = [header];
  const citations: ChatCitation[] = [];
  let used = header.length + footer.length;

  for (const row of hits.rows) {
    const index = citations.length + 1;
    const folder = folderById.get(row.card_id) ?? null;
    const body = compact(row.body).slice(0, CARD_BODY_CHARS);
    const entry = `[${index}] 《${row.title}》${folder ? `（${folderLabel(folder)}）` : ""}\n${body}`;
    if (used + entry.length > BLOCK_CHARS) {
      break;
    }
    used += entry.length;
    lines.push(entry);
    citations.push({
      index,
      cardId: row.card_id,
      title: row.title,
      folder,
      excerpt: body.slice(0, CITATION_EXCERPT_CHARS),
      quotes: (quotesByCard.get(row.card_id) ?? []).map((quote) =>
        compact(quote).slice(0, CITATION_EXCERPT_CHARS),
      ),
    });
  }

  if (citations.length === 0) {
    return null;
  }
  lines.push(footer);

  const block = lines.join("\n\n");
  return { block, citations, chars: block.length };
}
