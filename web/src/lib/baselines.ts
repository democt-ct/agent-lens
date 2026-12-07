/**
 * 每个数据集的本地「基线实验(Baseline)」持久化,以及自动匹配对比目标。
 * 存 localStorage["agentlens.baselines"],格式为 { [datasetId]: experimentId }。
 */

import type { ExperimentOut } from "../types";

const STORAGE_KEY = "agentlens.baselines";

export type BaselineMap = Record<string, string>;

export function getBaselineMap(): BaselineMap {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: BaselineMap = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof k === "string" && typeof v === "string" && v) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function setDatasetBaseline(datasetId: string, experimentId: string | null): BaselineMap {
  const next = getBaselineMap();
  if (experimentId) next[datasetId] = experimentId;
  else delete next[datasetId];
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // 隐私模式或配额满时忽略持久化失败
  }
  return next;
}

export interface ComparePeer {
  peer: ExperimentOut;
  kind: "baseline" | "previous";
}

/**
 * 为某个实验自动找最合适的 A 侧对比对象:
 * 1) 优先同数据集已标记的基线(且不是自己);
 * 2) 否则找同数据集按时间排在它之前的最近一个已完成实验(若它是最早的,则取最近的另一个已完成实验)。
 */
export function findComparePeer(
  experiments: ExperimentOut[],
  current: Pick<ExperimentOut, "id" | "dataset_id" | "created_at">,
  baselines: BaselineMap,
): ComparePeer | null {
  const sameDataset = experiments.filter((row) => row.dataset_id === current.dataset_id && row.id !== current.id);
  if (sameDataset.length === 0) return null;

  const baseId = baselines[current.dataset_id];
  if (baseId && baseId !== current.id) {
    const base = sameDataset.find((row) => row.id === baseId);
    if (base) return { peer: base, kind: "baseline" };
  }

  const completed = sameDataset.filter((row) => row.status === "COMPLETED");
  const pool = completed.length > 0 ? completed : sameDataset;
  const curMs = Date.parse(current.created_at) || 0;
  const sorted = [...pool].sort((a, b) => (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0));
  const older = sorted.find((row) => (Date.parse(row.created_at) || 0) <= curMs);
  return { peer: older ?? sorted[0], kind: "previous" };
}
