import { useMemo } from 'react';
import type { CleanupHarness } from './types';
import './volume-map.css';

/**
 * 体积地图 —— 每个 harness 一块，宽度与「可释放体积」成正比。
 *
 * 为什么是一排而不是条形图：这张表已经有 22 行，再叠 22 根条会把注意力拉到「谁最长」；
 * 一块面积图能一眼看出总量集中在前几项（系统临时 + QoderCN 就占七成），
 * 又不用额外一块图表区把台账挤走。块按体积从大到小排，和台账的顺序无关。
 *
 * 占比不到 1.2% 的项并成最后一块「其余 N 项」：22 个 harness 里十几个都是几十 KB，
 * 各自描一道边框会变成一排没信息的栅栏。
 */
const TAIL = 3;

export default function VolumeMap({
  items,
  selectedId,
  onSelect,
}: {
  items: CleanupHarness[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const { blocks, tail, total } = useMemo(() => {
    const live = items.filter((h) => h.reclaim > 0).sort((a, b) => b.reclaim - a.reclaim);
    const sum = live.reduce((a, h) => a + h.reclaim, 0) || 1;
    const head = live.filter((h) => (h.reclaim / sum) * 100 >= TAIL);
    const rest = live.filter((h) => (h.reclaim / sum) * 100 < TAIL);
    const blocks = head.map((h, i) => {
      const share = (h.reclaim / sum) * 100;
      return {
        id: h.id,
        name: h.name,
        bytes: h.reclaim,
        share,
        grow: Math.max(0.4, share),
        /** 太窄的块放不下字，交给 title 提示 */
        showName: share >= 9,
        showBytes: share >= 3,
        top: i === 0,
      };
    });
    const tail =
      rest.length > 0
        ? {
            count: rest.length,
            bytes: rest.reduce((a, h) => a + h.reclaim, 0),
            /** 合并块给个下限宽度，否则「其余 4 项」写不下 */
            grow: Math.max(10, rest.reduce((a, h) => a + (h.reclaim / sum) * 100, 0)),
          }
        : null;
    return { blocks, tail, total: sum };
  }, [items]);

  if (!blocks.length) return null;

  return (
    <div className="cln-map-wrap">
      <div className="cln-map-cap">
        <span>体积地图</span>
        <span className="cln-map-hint">
          面积 = 可释放体积 · 合计 {fmt(total)} · 点一块看明细
        </span>
      </div>
      <div className="cln-map">
        {blocks.map((b) => (
          <button
            key={b.id}
            type="button"
            className={
              'cln-map-cell ' +
              (b.top ? 'cln-map-top' : b.showBytes ? 'cln-map-mid' : 'cln-map-dim') +
              (selectedId === b.id ? ' cln-map-on' : '')
            }
            style={{ flexGrow: b.grow }}
            title={`${b.name} · ${fmt(b.bytes)}`}
            onClick={() => onSelect(b.id)}
          >
            {b.showName ? <span className="cln-map-nm">{b.name}</span> : null}
            {b.showBytes ? (
              <span className="cln-map-b">{b.showName ? fmt(b.bytes) : short(b.bytes)}</span>
            ) : null}
          </button>
        ))}
        {tail ? (
          <div
            className="cln-map-cell cln-map-mid cln-map-tail"
            style={{ flexGrow: tail.grow }}
            title={`其余 ${tail.count} 项 · ${fmt(tail.bytes)}`}
          >
            <span className="cln-map-nm">{`其余 ${tail.count} 项`}</span>
            <span className="cln-map-b">{fmt(tail.bytes)}</span>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function fmt(n: number): string {
  if (n >= 1073741824) return (n / 1073741824).toFixed(2) + ' GB';
  if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
  return n + ' B';
}

/** 窄块用的紧凑写法：50px 宽只能放下「143M」这种四个字符 */
function short(n: number): string {
  if (n >= 1073741824) return (n / 1073741824).toFixed(1) + 'G';
  if (n >= 1048576) return Math.round(n / 1048576) + 'M';
  if (n >= 1024) return Math.round(n / 1024) + 'K';
  return n + 'B';
}
