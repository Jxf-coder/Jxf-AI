import { Skeleton } from "./skeleton";

export interface TableSkeletonProps {
  /** 真实数据行数；实际渲染会夹取到 [minRows, maxRows] */
  rows: number;
  /** 真实可见列数；实际渲染会夹取到 [1, maxColumns] */
  columns: number;
  minRows?: number;
  maxRows?: number;
  maxColumns?: number;
  /** 读屏状态文案 */
  label?: string;
  /** 占位条宽度：staggered 首列 3/4、末列 1/2、其余 2/3；full 全部铺满 */
  barWidths?: "staggered" | "full";
  /** 表头骨架的上下内边距，供无顶部留白的表格覆盖 */
  headerPaddingClassName?: string;
  /** 行内边距，按业务表格行高传入，如 "py-3" */
  rowClassName?: string;
  /** 列间距，需与真实表格保持一致，避免加载完成后的宽度跳变 */
  gapClassName?: string;
  className?: string;
}

/**
 * L2 表格骨架：按真实行列数渲染占位，只负责结构与节奏，不承载数据。
 * 列模板用等分的 minmax(0, 1fr)，与客户列表等 grid 表格的默认列宽一致；
 * 需要固定列宽的业务表格可传入 rowClassName / gapClassName 或直接使用 Skeleton 组合。
 */
export function TableSkeleton({
  rows,
  columns,
  minRows = 6,
  maxRows = 50,
  maxColumns = 10,
  label = "正在读取列配置",
  barWidths = "staggered",
  headerPaddingClassName = "pb-3 pt-1",
  rowClassName = "py-3",
  gapClassName = "gap-4",
  className = "",
}: TableSkeletonProps) {
  const rowCount = Math.min(Math.max(rows, minRows), maxRows);
  const columnCount = Math.min(Math.max(columns, 1), maxColumns);
  const template = `repeat(${columnCount}, minmax(0, 1fr))`;
  const barWidth = (colIndex: number) => {
    if (barWidths === "full") {
      return "";
    }
    return colIndex === 0 ? " w-3/4" : colIndex === columnCount - 1 ? " w-1/2" : " w-2/3";
  };

  return (
    <div role="status" aria-label={label} className={`animate-pulse ${className}`}>
      <div
        aria-hidden="true"
        className={`grid items-center ${gapClassName} border-b border-black/[0.05] ${headerPaddingClassName}`}
        style={{ gridTemplateColumns: template }}
      >
        {Array.from({ length: columnCount }).map((_, index) => (
          <Skeleton key={index} className="h-2.5 rounded-full bg-black/[0.06]" />
        ))}
      </div>
      <ul aria-hidden="true" className="divide-y divide-black/[0.04]">
        {Array.from({ length: rowCount }).map((_, rowIndex) => (
          <li
            key={rowIndex}
            className={`grid items-center ${gapClassName} ${rowClassName}`}
            style={{ gridTemplateColumns: template }}
          >
            {Array.from({ length: columnCount }).map((_, colIndex) => (
              <Skeleton
                key={colIndex}
                className={`h-3 rounded-full bg-black/[0.05]${barWidth(colIndex)}`}
              />
            ))}
          </li>
        ))}
      </ul>
      <span className="sr-only">{label}</span>
    </div>
  );
}
