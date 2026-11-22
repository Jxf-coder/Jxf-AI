/**
 * 产品图片上传真实文件回归。
 *
 * 走真实 HTTP 链路：账号密码登录 → multipart 上传真实 PNG → 回读字节比对 →
 * 覆盖上传 → 删除 → 404；同时验证二维码 SVG 接口与非法类型拒绝。
 *
 * 前置：dev / 预览服务已启动（默认 http://127.0.0.1:3000），
 * 且 .env 中有 SEED_PASSWORD（开发种子管理员密码）。
 *
 * 运行：npm run test:product-image
 */
import { Client } from "pg";

const BASE = process.env.PRODUCT_TEST_BASE_URL ?? "http://127.0.0.1:3000";
const EMAIL = process.env.PRODUCT_TEST_EMAIL ?? "admin@jxf.local";
const PASSWORD = process.env.SEED_PASSWORD;
const TENANT = process.env.JXF_TENANT_ID;
const HOST = process.env.SEED_DB_HOST ?? "127.0.0.1";
const PORT = process.env.SEED_DB_PORT ?? process.env.POSTGRES_PORT ?? "5432";
const OWNER_URL = `postgresql://${process.env.JXF_OWNER_USER}:${process.env.JXF_OWNER_PASSWORD}@${HOST}:${PORT}/${process.env.POSTGRES_DB}`;

/** 1x1 红色 PNG 与 1x1 蓝色 PNG，用于验证真实字节往返 */
const RED_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64",
);
const BLUE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

let passed = 0;
let failed = 0;

function check(name, condition, detail = "") {
  if (condition) {
    passed += 1;
    console.log(`[PASS] ${name}`);
  } else {
    failed += 1;
    console.error(`[FAIL] ${name}${detail ? ` :: ${detail}` : ""}`);
  }
}

const cookies = new Map();

function rememberCookies(response) {
  const values =
    typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : [response.headers.get("set-cookie") ?? ""];
  for (const value of values) {
    const pair = value.split(";")[0];
    const index = pair.indexOf("=");
    if (index > 0) {
      cookies.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
    }
  }
}

function cookieHeader() {
  return Array.from(cookies.entries())
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
}

async function login() {
  const csrfResponse = await fetch(`${BASE}/api/auth/csrf`);
  rememberCookies(csrfResponse);
  const { csrfToken } = await csrfResponse.json();
  const body = new URLSearchParams({
    email: EMAIL,
    password: PASSWORD ?? "",
    csrfToken,
    callbackUrl: `${BASE}/crm/products`,
  });
  const response = await fetch(`${BASE}/api/auth/callback/credentials`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      cookie: cookieHeader(),
      "x-auth-return-redirect": "1",
    },
    body,
    redirect: "manual",
  });
  rememberCookies(response);
  const sessionResponse = await fetch(`${BASE}/api/auth/session`, {
    headers: { cookie: cookieHeader() },
  });
  const session = await sessionResponse.json().catch(() => ({}));
  return Boolean(session?.user?.id);
}

async function upload(productId, bytes, type, filename) {
  const form = new FormData();
  form.append("productId", productId);
  form.append("file", new Blob([bytes], { type }), filename);
  const response = await fetch(`${BASE}/api/crm/products/image`, {
    method: "POST",
    headers: { cookie: cookieHeader() },
    body: form,
  });
  const json = await response.json().catch(() => ({}));
  return { status: response.status, json };
}

async function fetchImage(productId) {
  const response = await fetch(`${BASE}/api/crm/products/image/${productId}`, {
    headers: { cookie: cookieHeader() },
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  return { status: response.status, type: response.headers.get("content-type") ?? "", bytes };
}

async function main() {
  if (!PASSWORD) {
    throw new Error("缺少 SEED_PASSWORD，无法用开发种子管理员登录");
  }
  if (!TENANT) {
    throw new Error("缺少 JXF_TENANT_ID");
  }

  const owner = new Client({ connectionString: OWNER_URL, application_name: "jxf-product-image-test" });
  await owner.connect();
  let productId = "";
  try {
    const loginOk = await login();
    check("账号密码登录获得会话", loginOk);
    if (!loginOk) {
      throw new Error("登录失败，检查 SEED_PASSWORD 或服务地址");
    }

    const user = await owner.query("select id from users where email = $1 limit 1", [EMAIL]);
    const userId = user.rows[0]?.id;
    const department = await owner.query(
      `select id from departments
        where tenant_id = $1
        order by parent_id nulls first, created_at
        limit 1`,
      [TENANT],
    );
    const departmentId = department.rows[0]?.id;
    if (!userId || !departmentId) {
      throw new Error("缺少管理员用户或部门数据，请先执行 npm run seed");
    }

    const code = `IMG-${Date.now()}`;
    const inserted = await owner.query(
      `insert into products (tenant_id, department_id, code, name, status, created_by)
       values ($1, $2, $3, $4, 'active', $5)
       returning id`,
      [TENANT, departmentId, code, "图片回归测试产品", userId],
    );
    productId = inserted.rows[0].id;
    check("创建测试产品", Boolean(productId));

    const first = await upload(productId, RED_PNG, "image/png", "red.png");
    check("上传 PNG 返回成功", first.status === 200 && first.json.ok === true, JSON.stringify(first.json));
    const firstImage = await fetchImage(productId);
    check(
      "回读图片类型与字节一致",
      firstImage.status === 200 &&
        firstImage.type.startsWith("image/png") &&
        firstImage.bytes.equals(RED_PNG),
      `${firstImage.status} ${firstImage.type} ${firstImage.bytes.length}B`,
    );

    const second = await upload(productId, BLUE_PNG, "image/png", "blue.png");
    check("覆盖上传成功", second.status === 200 && second.json.ok === true);
    const secondImage = await fetchImage(productId);
    check("覆盖后回读为新图片", secondImage.bytes.equals(BLUE_PNG), `${secondImage.bytes.length}B`);

    const rejected = await upload(productId, Buffer.from("not an image"), "text/plain", "note.txt");
    check("非图片类型被拒绝（415）", rejected.status === 415, String(rejected.status));

    const qrResponse = await fetch(`${BASE}/api/crm/products/qr?payload=IMG-QR-CHECK&size=180`, {
      headers: { cookie: cookieHeader() },
    });
    const qrBody = await qrResponse.text();
    check(
      "二维码接口返回 SVG",
      qrResponse.status === 200 &&
        (qrResponse.headers.get("content-type") ?? "").includes("image/svg+xml") &&
        qrBody.includes("<svg"),
      `${qrResponse.status} ${qrResponse.headers.get("content-type")}`,
    );

    const removed = await fetch(`${BASE}/api/crm/products/image?productId=${productId}`, {
      method: "DELETE",
      headers: { cookie: cookieHeader() },
    });
    const removedJson = await removed.json().catch(() => ({}));
    check("删除图片成功", removed.status === 200 && removedJson.ok === true);
    const afterDelete = await fetchImage(productId);
    check("删除后回读 404", afterDelete.status === 404, String(afterDelete.status));
  } finally {
    if (productId) {
      await owner.query("delete from products where id = $1", [productId]).catch(() => undefined);
    }
    await owner.end();
  }

  console.log(`\n[product-image] passed=${passed} failed=${failed}`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`[product-image] 执行失败：${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
