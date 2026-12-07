/** 数据集详情页:按桶筛选、删除、单条新增、JSONL 粘贴 / 文件上传导入(带格式示例与结果反馈)。 */

import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import {
  createDatasetItem,
  deleteDataset,
  deleteDatasetItem,
  importDatasetItems,
  listDatasetItems,
  listDatasets,
} from "../api";
import type { DatasetItemOut, DatasetOut, ImportResult } from "../types";
import { cn } from "../lib/cn";
import { formatTime } from "../lib/format";
import {
  bucketLabel,
  DEFAULT_BUCKETS,
  describeImportError,
  IMPORT_EXAMPLE,
  parseImportText,
  sortBuckets,
} from "../lib/eval";
import { BucketBadge } from "../components/Badge";
import { IconArrowLeft, IconArrowRight, IconChevronDown, IconChevronLeft, IconChevronRight, IconFile, IconInbox, IconPlus, IconRefresh, IconSearch, IconSearchX, IconTrash, IconUpload } from "../components/icons";
import { withSearch } from "../components/Layout";
import { ConfirmDialog, Modal } from "../components/Modal";
import JsonView from "../components/JsonView";
import { EmptyState, ErrorState, LoadingBar, TableSkeleton } from "../components/States";
import { TagInput } from "../components/TagInput";
import { Button, CopyButton, Panel, Segmented } from "../components/ui";
import { FormRow, SelectField, TextArea, TextField, controlClass } from "../components/forms";

const LIMIT = 100;
const CUSTOM = "__custom__";
const DEFAULT_BEHAVIOR = "normal_answer";

/** 列宽(px):桶 / 用例输入(自适应)/ 预期工具 / 预期行为 / 来源 / 操作 */
const COLS: Array<number | undefined> = [72, undefined, 180, 150, 120, 72];
const TH = "h-9 px-3 text-left text-2xs font-medium text-fg-3 whitespace-nowrap";
const TD = "px-3 py-2 align-middle";

/** 用例 metadata 里的来源:转用例时自动带的 source_trace_id,或导入时写的 source */
function sourceOf(item: DatasetItemOut): { traceId?: string; text: string } | null {
  const meta = item.metadata;
  if (!meta || typeof meta !== "object") return null;
  const record = meta as Record<string, unknown>;
  if (typeof record.source_trace_id === "string" && record.source_trace_id) {
    return { traceId: record.source_trace_id, text: "来自追踪" };
  }
  if (typeof record.source === "string" && record.source) return { text: record.source };
  return null;
}

export default function DatasetDetailPage() {
  const { id = "" } = useParams<{ id: string }>();
  const location = useLocation();
  const navigate = useNavigate();

  // 数据集元信息(列表接口里找;契约没有单条 GET)
  const [dataset, setDataset] = useState<DatasetOut | null>(null);
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  // 用例列表
  const [items, setItems] = useState<DatasetItemOut[]>([]);
  const [total, setTotal] = useState(0);
  const [itemsLoading, setItemsLoading] = useState(false);
  const [itemsSettled, setItemsSettled] = useState(false);
  const [itemsError, setItemsError] = useState<string | null>(null);
  const [bucket, setBucket] = useState("");
  const [offset, setOffset] = useState(0);
  const [queryInput, setQueryInput] = useState("");
  const [query, setQuery] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);

  useEffect(() => {
    document.title = dataset ? `${dataset.name} · AgentLens` : "数据集 · AgentLens";
  }, [dataset]);

  // 换数据集时重置筛选与分页
  useEffect(() => {
    setBucket("");
    setOffset(0);
    setQueryInput("");
    setQuery("");
    setExpandedId(null);
  }, [id]);

  // 元信息:从列表里找当前 id
  useEffect(() => {
    if (!id) return;
    let alive = true;
    setRefreshing(true);
    listDatasets()
      .then((list) => {
        if (!alive) return;
        const found = list.find((row) => row.id === id) ?? null;
        setDataset(found);
        setError(found ? null : "没有找到这个数据集,它可能已经被删除了。");
        setPhase(found ? "ready" : "error");
      })
      .catch((e: unknown) => {
        if (!alive) return;
        setError(e instanceof Error ? e.message : String(e));
        setPhase("error");
      })
      .finally(() => {
        if (alive) setRefreshing(false);
      });
    return () => {
      alive = false;
    };
  }, [id, tick]);

  // 用例列表随筛选 / 分页 / 刷新变化
  useEffect(() => {
    if (!id) return;
    let alive = true;
    setItemsLoading(true);
    setItemsError(null);
    listDatasetItems(id, { bucket: bucket || undefined, limit: LIMIT, offset })
      .then((data) => {
        if (!alive) return;
        setItems(data.items);
        setTotal(data.total);
      })
      .catch((e: unknown) => {
        if (alive) setItemsError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!alive) return;
        setItemsLoading(false);
        setItemsSettled(true);
      });
    return () => {
      alive = false;
    };
  }, [id, bucket, offset, tick]);

  // 关键词(只在本页已加载的数据里筛,停顿 300ms 生效)
  useEffect(() => {
    const next = queryInput.trim();
    if (next === query) return;
    const timer = window.setTimeout(() => setQuery(next), 300);
    return () => window.clearTimeout(timer);
  }, [queryInput, query]);

  const reload = () => setTick((value) => value + 1);
  const page = Math.floor(offset / LIMIT) + 1;
  const pages = Math.max(1, Math.ceil(total / LIMIT));
  const visibleItems = query
    ? items.filter((item) => item.input.includes(query) || item.bucket.includes(query))
    : items;

  /* ───────────────────────── 导入 ───────────────────────── */
  const [importOpen, setImportOpen] = useState(false);
  const [importMode, setImportMode] = useState<"paste" | "file">("paste");
  const [importText, setImportText] = useState("");
  const [loadedFileName, setLoadedFileName] = useState("");
  const [showExample, setShowExample] = useState(true);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const parsed = useMemo(() => parseImportText(importText), [importText]);

  const openImport = () => {
    setImportError(null);
    setImportResult(null);
    setImportOpen(true);
  };

  const onPickFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const text = await file.text();
      setImportText(text);
      setLoadedFileName(file.name);
      setImportMode("paste");
    } catch (e) {
      setImportError(`读取文件失败:${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const submitImport = async () => {
    if (parsed.items.length === 0) return;
    setImporting(true);
    setImportError(null);
    try {
      const result = await importDatasetItems(id, { items: parsed.items });
      setImportResult(result);
      setOffset(0);
      reload();
    } catch (e) {
      setImportError(e instanceof Error ? e.message : String(e));
    } finally {
      setImporting(false);
    }
  };

  /* ───────────────────────── 单条新增 ───────────────────────── */
  const [addOpen, setAddOpen] = useState(false);
  const [addBucket, setAddBucket] = useState<string>(DEFAULT_BUCKETS[0]);
  const [addCustomBucket, setAddCustomBucket] = useState("");
  const [addInput, setAddInput] = useState("");
  const [addTools, setAddTools] = useState<string[]>([]);
  const [addBehavior, setAddBehavior] = useState(DEFAULT_BEHAVIOR);
  const [addMetadata, setAddMetadata] = useState("");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const metadataError = useMemo(() => {
    const text = addMetadata.trim();
    if (!text) return null;
    try {
      const value = JSON.parse(text) as unknown;
      if (value === null || typeof value !== "object" || Array.isArray(value)) return "metadata 必须是 JSON 对象";
      return null;
    } catch (e) {
      return `metadata 不是合法 JSON:${e instanceof Error ? e.message : String(e)}`;
    }
  }, [addMetadata]);

  const openAdd = () => {
    setAddError(null);
    setAddOpen(true);
  };

  const submitAdd = async () => {
    const bucketValue = addBucket === CUSTOM ? addCustomBucket.trim() : addBucket;
    if (!bucketValue) {
      setAddError("请填写分桶名");
      return;
    }
    if (!addInput.trim()) {
      setAddError("请填写用例输入");
      return;
    }
    if (metadataError) {
      setAddError(metadataError);
      return;
    }
    setAdding(true);
    setAddError(null);
    try {
      await createDatasetItem(id, {
        bucket: bucketValue,
        input: addInput.trim(),
        expected_tools: addTools,
        expected_behavior: addBehavior,
        metadata: addMetadata.trim() ? (JSON.parse(addMetadata) as Record<string, unknown>) : null,
      });
      setAddOpen(false);
      setAddInput("");
      setAddTools([]);
      setAddMetadata("");
      setBucket("");
      setOffset(0);
      reload();
    } catch (e) {
      setAddError(e instanceof Error ? e.message : String(e));
    } finally {
      setAdding(false);
    }
  };

  /* ───────────────────────── 删除 ───────────────────────── */
  const [pendingDeleteItem, setPendingDeleteItem] = useState<DatasetItemOut | null>(null);
  const [deletingItem, setDeletingItem] = useState(false);
  const [deleteItemError, setDeleteItemError] = useState<string | null>(null);
  const [deleteDatasetOpen, setDeleteDatasetOpen] = useState(false);
  const [deletingDataset, setDeletingDataset] = useState(false);
  const [deleteDatasetError, setDeleteDatasetError] = useState<string | null>(null);

  const confirmDeleteItem = async () => {
    if (!pendingDeleteItem) return;
    setDeletingItem(true);
    setDeleteItemError(null);
    try {
      await deleteDatasetItem(id, pendingDeleteItem.id);
      setPendingDeleteItem(null);
      reload();
    } catch (e) {
      setDeleteItemError(e instanceof Error ? e.message : String(e));
    } finally {
      setDeletingItem(false);
    }
  };

  const confirmDeleteDataset = async () => {
    setDeletingDataset(true);
    setDeleteDatasetError(null);
    try {
      await deleteDataset(id);
      navigate(withSearch("/datasets", location.search), { replace: true });
    } catch (e) {
      setDeleteDatasetError(e instanceof Error ? e.message : String(e));
      setDeletingDataset(false);
    }
  };

  if (phase === "loading") {
    return (
      <div>
        <div className="mb-4 h-7 w-56 animate-pulse rounded-md bg-surface-3 motion-reduce:animate-none" />
        <Panel className="overflow-hidden">
          <TableSkeleton cols={6} label="正在加载数据集" />
        </Panel>
      </div>
    );
  }

  if (phase === "error" || !dataset) {
    return (
      <Panel>
        <ErrorState
          title="数据集加载失败"
          message={error ?? "加载失败。"}
          hint="数据集可能刚被删除。回到列表看看,或者重试一次。"
          onRetry={reload}
          actions={
            <Link
              to={withSearch("/datasets", location.search)}
              className="inline-flex h-8 items-center rounded-md border border-line bg-surface px-3 text-sm font-medium text-fg transition-colors hover:border-line-strong hover:bg-surface-2 motion-reduce:transition-none"
            >
              返回数据集列表
            </Link>
          }
        />
      </Panel>
    );
  }

  // 筛选项 = 数据集的桶 ∪ 当前页里出现的桶(自定义桶也能筛)
  const bucketOptions = sortBuckets([
    ...Object.keys(dataset.bucket_counts ?? {}),
    ...items.map((item) => item.bucket),
  ]);
  const hasFilter = Boolean(bucket || query);
  const showItemsSkeleton = itemsLoading && !itemsSettled;
  const reloadingItems = itemsLoading && itemsSettled;
  const search = location.search;

  return (
    <div className="space-y-4">
      {/* 头部:返回、名称、说明、分桶徽标、操作 */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <Link
            to={withSearch("/datasets", search)}
            className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
          >
            <IconArrowLeft size={13} />
            数据集
          </Link>
          <h1 className="mt-1 flex flex-wrap items-center gap-2 text-xl font-semibold tracking-tight text-fg">
            <span className="min-w-0 break-words">{dataset.name}</span>
            <BucketBadges dataset={dataset} />
          </h1>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-3">
            {dataset.description && <span className="text-fg-2">{dataset.description}</span>}
            <span className="font-mono">{dataset.project_id}</span>
            <time dateTime={dataset.created_at} className="font-mono tabular-nums">
              创建于 {formatTime(dataset.created_at)}
            </time>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" onClick={openImport}>
            <IconUpload size={14} />
            导入用例
          </Button>
          <Button onClick={openAdd}>
            <IconPlus size={14} />
            新增一条
          </Button>
          <Link
            to={withSearch(`/experiments?dataset_id=${encodeURIComponent(dataset.id)}&new=1`, search)}
            className="inline-flex h-8 items-center gap-1 rounded-md border border-line bg-surface px-3 text-sm font-medium text-fg transition-colors hover:border-line-strong hover:bg-surface-2 motion-reduce:transition-none"
            title="用这个数据集跑一轮评测"
          >
            新建评测实验
          </Link>
          <Button
            variant="ghost"
            onClick={() => {
              setDeleteDatasetError(null);
              setDeleteDatasetOpen(true);
            }}
            className="text-danger-fg hover:bg-danger-soft hover:text-danger-fg"
            title="删除数据集(连同全部用例)"
          >
            <IconTrash size={14} />
            删除
          </Button>
          <Button onClick={reload} disabled={refreshing} aria-label="刷新">
            <IconRefresh size={14} className={cn(refreshing && "animate-spin motion-reduce:animate-none")} />
          </Button>
        </div>
      </div>

      {/* 筛选:分桶 + 关键词 */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap items-center gap-1 rounded-md border border-line bg-surface p-0.5">
          <FilterChip active={bucket === ""} onClick={() => { setBucket(""); setOffset(0); }}>
            全部 <span className="tabular-nums">{dataset.item_count}</span>
          </FilterChip>
          {bucketOptions.map((name) => (
            <FilterChip key={name} active={bucket === name} onClick={() => { setBucket(name); setOffset(0); }} title={bucketLabel(name)}>
              <BucketBadge bucket={name} />
              <span className="tabular-nums">{dataset.bucket_counts?.[name] ?? ""}</span>
            </FilterChip>
          ))}
        </div>
        <div className="relative min-w-[200px] max-w-sm flex-1">
          <IconSearch size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-fg-3" />
          <input
            type="text"
            aria-label="在本页里搜索用例"
            value={queryInput}
            onChange={(event) => setQueryInput(event.target.value)}
            placeholder="在本页里搜索题目或分桶"
            className={cn(controlClass, "pr-8 pl-8")}
          />
        </div>
        {hasFilter && (
          <Button variant="ghost" size="sm" onClick={() => { setBucket(""); setOffset(0); setQueryInput(""); setQuery(""); }}>
            清除筛选
          </Button>
        )}
      </div>

      <Panel className="overflow-hidden">
        {reloadingItems && <LoadingBar />}
        {showItemsSkeleton ? (
          <TableSkeleton cols={6} rows={8} label="正在加载用例" />
        ) : itemsError ? (
          <ErrorState title="用例加载失败" message={itemsError} onRetry={reload} />
        ) : visibleItems.length === 0 ? (
          dataset.item_count === 0 ? (
            <EmptyState
              icon={<IconInbox size={24} />}
              title="这个数据集还没有用例"
              description="把评测题目导进来:可以粘贴 JSONL、上传文件,或者手动新增一条;追踪详情页也能一键转成用例。"
              actions={
                <>
                  <Button variant="primary" onClick={openImport}>
                    <IconUpload size={14} />
                    导入用例
                  </Button>
                  <Button onClick={openAdd}>
                    <IconPlus size={14} />
                    新增一条
                  </Button>
                </>
              }
            />
          ) : (
            <EmptyState
              icon={<IconSearchX size={24} />}
              title="没有符合条件的用例"
              description="换个分桶或关键词试试;关键词只在本页已加载的用例里找。"
              actions={
                <Button variant="primary" onClick={() => { setBucket(""); setOffset(0); setQueryInput(""); setQuery(""); }}>
                  清除筛选
                </Button>
              }
            />
          )
        ) : (
          <>
            <p className="border-b border-line px-3 py-1.5 text-2xs text-fg-3 xl:hidden">
              列比较多,左右滑动可以看完整的一行
            </p>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[860px] table-fixed text-sm">
                <colgroup>
                  {COLS.map((width, index) =>
                    width ? <col key={index} style={{ width }} /> : <col key={index} />,
                  )}
                </colgroup>
                <thead>
                  <tr className="border-b border-line bg-surface-2/60">
                    <th scope="col" className={TH}>桶</th>
                    <th scope="col" className={TH}>用例输入</th>
                    <th scope="col" className={TH}>预期工具</th>
                    <th scope="col" className={TH}>预期行为</th>
                    <th scope="col" className={TH}>来源</th>
                    <th scope="col" className={`${TH} text-right`}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleItems.map((item) => {
                    const source = sourceOf(item);
                    const expanded = expandedId === item.id;
                    return (
                      <Fragment key={item.id}>
                        <tr
                          className={cn(
                            "border-b border-line transition-colors duration-100 hover:bg-surface-2 motion-reduce:transition-none",
                            expanded && "bg-surface-2",
                          )}
                        >
                          <td className={TD} title={bucketLabel(item.bucket)}>
                            <BucketBadge bucket={item.bucket} />
                          </td>
                          <td className={`${TD}`}>
                            <button
                              type="button"
                              onClick={() => setExpandedId(expanded ? null : item.id)}
                              aria-expanded={expanded}
                              className="flex w-full items-start gap-2 text-left outline-none"
                            >
                              <IconChevronRight
                                size={12}
                                className={cn("mt-1 shrink-0 text-fg-3 transition-transform duration-150 motion-reduce:transition-none", expanded && "rotate-90")}
                              />
                              <span className="min-w-0 truncate text-fg">{item.input}</span>
                            </button>
                          </td>
                          <td className={`${TD}`}>
                            {item.expected_tools.length === 0 ? (
                              <span className="text-xs text-fg-3">不调工具</span>
                            ) : (
                              <span className="flex flex-wrap gap-1" title={item.expected_tools.join(", ")}>
                                {item.expected_tools.map((tool) => (
                                  <span key={tool} className="max-w-[160px] truncate rounded-sm bg-surface-3 px-1.5 py-0.5 font-mono text-2xs text-fg-2">
                                    {tool}
                                  </span>
                                ))}
                              </span>
                            )}
                          </td>
                          <td className={`${TD} truncate font-mono text-xs text-fg-2`} title={item.expected_behavior ?? ""}>
                            {item.expected_behavior ?? <span className="text-fg-3">-</span>}
                          </td>
                          <td className={`${TD}`}>
                            {source ? (
                              source.traceId ? (
                                <Link
                                  to={withSearch(`/traces/${source.traceId}`, search)}
                                  className="inline-flex items-center gap-1 text-xs text-accent hover:underline"
                                  title={source.traceId}
                                >
                                  <IconFile size={12} />
                                  来自追踪
                                </Link>
                              ) : (
                              <span className="truncate font-mono text-xs text-fg-3" title={source.text}>
                                {source.text}
                              </span>
                              )
                            ) : (
                              <span className="text-xs text-fg-3">-</span>
                            )}
                          </td>
                          <td className={`${TD} text-right`}>
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-label="删除这条用例"
                              title="删除用例"
                              onClick={() => {
                                setDeleteItemError(null);
                                setPendingDeleteItem(item);
                              }}
                              className="text-danger-fg hover:bg-danger-soft hover:text-danger-fg"
                            >
                              <IconTrash size={14} />
                            </Button>
                          </td>
                        </tr>
                        {expanded && (
                          <tr className="border-b border-line bg-surface-2/60">
                            <td colSpan={6} className="px-4 py-3">
                              <div className="grid gap-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
                                <div>
                                  <h3 className="text-2xs font-medium text-fg-3">完整输入</h3>
                                  <p className="mt-1 max-h-48 overflow-auto text-sm leading-6 break-words whitespace-pre-wrap text-fg">{item.input}</p>
                                  <p className="mt-2 text-2xs text-fg-3">
                                    用例 ID <span className="font-mono text-fg-2">{item.id}</span>
                                    {item.metadata?.note ? <> · 备注:{String(item.metadata.note)}</> : null}
                                  </p>
                                </div>
                                <div>
                                  <h3 className="text-2xs font-medium text-fg-3">metadata</h3>
                                  <div className="mt-1">
                                    <JsonView value={item.metadata ?? {}} maxHeight={200} />
                                  </div>
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-3 py-2 text-xs text-fg-3">
              <span className="tabular-nums">
                {query ? `本页匹配 ${visibleItems.length} 条,` : `第 ${offset + 1}-${Math.min(offset + LIMIT, total)} 条,`}共 {total} 条
              </span>
              <div className="flex items-center gap-2">
                <Button size="sm" disabled={offset === 0 || itemsLoading} onClick={() => setOffset(Math.max(0, offset - LIMIT))}>
                  <IconChevronLeft size={12} />
                  上一页
                </Button>
                <span className="tabular-nums">第 {page} / {pages} 页</span>
                <Button size="sm" disabled={offset + LIMIT >= total || itemsLoading} onClick={() => setOffset(offset + LIMIT)}>
                  下一页
                  <IconChevronRight size={12} />
                </Button>
              </div>
            </div>
          </>
        )}
      </Panel>

      <Link
        to={withSearch(`/experiments?dataset_id=${encodeURIComponent(dataset.id)}`, search)}
        className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
      >
        查看这个数据集跑过的评测实验
        <IconArrowRight size={13} />
      </Link>

      {/* 导入弹窗 */}
      <Modal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        size="lg"
        title="导入用例"
        description="支持 JSONL(一行一条)或 JSON 数组;# 开头的行是注释。格式不对的行会被跳过,并在结果里说明原因。"
        footer={
          importResult ? (
            <>
              <Button
                variant="secondary"
                onClick={() => {
                  setImportText("");
                  setLoadedFileName("");
                  setImportResult(null);
                }}
              >
                继续导入
              </Button>
              <Button variant="primary" onClick={() => setImportOpen(false)}>
                完成
              </Button>
            </>
          ) : (
            <>
              {importError && (
                <p role="alert" className="basis-full rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger-fg">
                  {importError}
                </p>
              )}
              <Button variant="secondary" onClick={() => setImportOpen(false)} disabled={importing}>
                取消
              </Button>
              <Button variant="primary" onClick={submitImport} disabled={importing || parsed.items.length === 0}>
                <IconUpload size={14} />
                {importing ? "导入中…" : `导入 ${parsed.items.length} 条`}
              </Button>
            </>
          )
        }
      >
        <div className="space-y-4">
          {importResult ? (
            <div role="status" className="space-y-3">
              <div className="flex items-center gap-3 rounded-md border border-ok/30 bg-ok-soft px-3 py-2.5">
                <IconFile size={18} className="shrink-0 text-ok" />
                <div className="text-sm text-fg">
                  导入完成:成功 <span className="font-mono font-semibold text-ok tabular-nums">{importResult.imported}</span> 条
                  {importResult.skipped > 0 ? (
                    <>
                      ,跳过 <span className="font-mono font-semibold text-warn tabular-nums">{importResult.skipped}</span> 条
                    </>
                  ) : null}
                </div>
              </div>
              {importResult.errors.length > 0 && (
                <div>
                  <h3 className="text-xs font-medium text-fg-2">被跳过的行</h3>
                  <ul className="mt-1.5 max-h-48 space-y-1 overflow-auto rounded-md border border-line bg-surface-2 p-2 text-xs">
                    {importResult.errors.map((row, index) => (
                      <li key={index} className="break-words text-fg-2">
                        <span className="font-mono text-fg-3 tabular-nums">{index + 1}.</span> {describeImportError(row)}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          ) : (
            <>
              <Segmented
                label="导入方式"
                value={importMode}
                onChange={setImportMode}
                options={[
                  { value: "paste", label: "粘贴 JSONL", icon: <IconFile size={12} /> },
                  { value: "file", label: "上传文件", icon: <IconUpload size={12} /> },
                ]}
              />

              {importMode === "file" && (
                <label className="flex cursor-pointer flex-col items-center justify-center gap-1 rounded-md border border-dashed border-line-strong bg-surface-2 px-4 py-8 text-center transition-colors hover:border-accent hover:bg-accent-soft motion-reduce:transition-none">
                  <IconUpload size={22} className="text-fg-3" />
                  <span className="text-sm text-fg">点击选择文件</span>
                  <span className="text-2xs text-fg-3">.jsonl / .json / .txt,UTF-8 编码;读取后会显示在下方,可再检查</span>
                  <input
                    type="file"
                    accept=".jsonl,.json,.txt,application/json,text/plain"
                    className="sr-only"
                    onChange={(event) => {
                      void onPickFile(event.target.files?.[0]);
                      event.target.value = "";
                    }}
                  />
                </label>
              )}

              {importMode === "paste" && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-fg-2">内容</span>
                    {loadedFileName && (
                      <span className="text-2xs text-fg-3">
                        已读取文件 <span className="font-mono text-fg-2">{loadedFileName}</span>
                        <button type="button" className="ml-2 text-accent hover:underline" onClick={() => { setLoadedFileName(""); setImportMode("file"); }}>
                          换一个文件
                        </button>
                      </span>
                    )}
                  </div>
                  <textarea
                    value={importText}
                    onChange={(event) => setImportText(event.target.value)}
                    rows={10}
                    spellCheck={false}
                    placeholder={'{"bucket":"A_single_tool","input":"你的题目","expected_tools":["search_knowledge"]}'}
                    className="w-full resize-y rounded-md border border-line bg-surface-2 p-3 font-mono text-xs leading-5 text-fg transition-colors placeholder:text-fg-3 hover:border-line-strong focus:border-accent focus:ring-2 focus:ring-accent/25 focus:outline-none motion-reduce:transition-none"
                  />
                </div>
              )}

              {/* 实时校验反馈 */}
              {importText.trim() && (
                <div
                  role="status"
                  className={cn(
                    "rounded-md border px-3 py-2 text-xs",
                    parsed.errors.length === 0 ? "border-ok/30 bg-ok-soft text-ok" : "border-warn/30 bg-warn-soft text-warn",
                  )}
                >
                  解析结果:可导入 <span className="font-mono font-semibold tabular-nums">{parsed.items.length}</span> 条
                  {parsed.errors.length > 0 ? (
                    <>
                      ;<span className="font-mono font-semibold tabular-nums">{parsed.errors.length}</span> 行有问题,将被跳过
                    </>
                  ) : null}
                  {parsed.errors.length > 0 && (
                    <ul className="mt-1.5 max-h-28 space-y-0.5 overflow-auto text-fg-2">
                      {parsed.errors.slice(0, 5).map((row) => (
                        <li key={`${row.line}-${row.message}`}>
                          第 <span className="font-mono tabular-nums">{row.line}</span> 行:{row.message}
                        </li>
                      ))}
                      {parsed.errors.length > 5 && <li>…另有 {parsed.errors.length - 5} 行</li>}
                    </ul>
                  )}
                </div>
              )}

              {/* 格式示例 */}
              <div className="rounded-md border border-line bg-surface-2">
                <button
                  type="button"
                  onClick={() => setShowExample((value) => !value)}
                  aria-expanded={showExample}
                  className="flex w-full items-center gap-1 px-3 py-2 text-left text-xs font-medium text-fg-2 hover:text-fg"
                >
                  <IconChevronDown size={12} className={cn("transition-transform duration-150 motion-reduce:transition-none", !showExample && "-rotate-90")} />
                  格式示例
                  <span className="ml-auto text-2xs font-normal text-fg-3">必填 bucket、input;其余可选</span>
                  <CopyButton value={IMPORT_EXAMPLE} label="复制示例" size="sm" />
                </button>
                {showExample && (
                  <pre className="overflow-auto border-t border-line px-3 py-2 font-mono text-2xs leading-5 whitespace-pre-wrap text-fg-2">
                    {IMPORT_EXAMPLE}
                  </pre>
                )}
              </div>
            </>
          )}
        </div>
      </Modal>

      {/* 单条新增 */}
      <Modal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        title="新增一条用例"
        footer={
          <>
            {addError && (
              <p role="alert" className="basis-full rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger-fg">
                {addError}
              </p>
            )}
            <Button variant="secondary" onClick={() => setAddOpen(false)} disabled={adding}>
              取消
            </Button>
            <Button variant="primary" onClick={submitAdd} disabled={adding || !addInput.trim()}>
              {adding ? "保存中…" : "保存"}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <TextArea
            label="用例输入"
            extra="必填"
            value={addInput}
            onChange={(event) => setAddInput(event.target.value)}
            rows={4}
            placeholder="要问被测 Agent 的题目"
            autoFocus
          />
          <FormRow>
            <SelectField label="分桶" value={addBucket} onChange={(event) => setAddBucket(event.target.value)}>
              {DEFAULT_BUCKETS.map((name) => (
                <option key={name} value={name}>{bucketLabel(name)}</option>
              ))}
              <option value={CUSTOM}>自定义…</option>
            </SelectField>
            <SelectField label="预期行为" value={addBehavior} onChange={(event) => setAddBehavior(event.target.value)}>
              <option value={DEFAULT_BEHAVIOR}>normal_answer(正常回答)</option>
              <option value="refusal">refusal(应拒答)</option>
            </SelectField>
          </FormRow>
          {addBucket === CUSTOM && (
            <TextField label="自定义分桶名" value={addCustomBucket} onChange={(event) => setAddCustomBucket(event.target.value)} placeholder="如 D_clarify" />
          )}
          <div>
            <div className="mb-1.5 text-xs font-medium text-fg-2">预期工具</div>
            <TagInput value={addTools} onChange={setAddTools} placeholder="输入工具名后回车,如 search_knowledge" />
            <p className="mt-1 text-2xs leading-4 text-fg-3">C 桶陷阱题留空(表示不应调用任何工具)。</p>
          </div>
          <TextArea
            label="metadata(可选,JSON 对象)"
            error={metadataError}
            value={addMetadata}
            onChange={(event) => setAddMetadata(event.target.value)}
            rows={3}
            placeholder='{"source": "manual", "max_steps": 4}'
          />
        </div>
      </Modal>

      <ConfirmDialog
        open={pendingDeleteItem !== null}
        onClose={() => setPendingDeleteItem(null)}
        onConfirm={confirmDeleteItem}
        busy={deletingItem}
        error={deleteItemError}
        title="删除这条用例?"
        confirmLabel="确认删除"
        message={
          <>
            这条用例会被删除,无法恢复;已经跑过的实验结果不受影响。
            <span className="mt-1 block max-h-20 overflow-hidden text-xs text-fg-3">{pendingDeleteItem?.input}</span>
          </>
        }
      />
      <ConfirmDialog
        open={deleteDatasetOpen}
        onClose={() => setDeleteDatasetOpen(false)}
        onConfirm={confirmDeleteDataset}
        busy={deletingDataset}
        error={deleteDatasetError}
        title="删除这个数据集?"
        confirmLabel="确认删除"
        message={
          <>
            「{dataset.name}」和它的 {dataset.item_count} 条用例会被一起删除,无法恢复;已经跑过的实验与追踪不受影响。
          </>
        }
      />
    </div>
  );
}

/** 头部的分桶徽标 + 条数 */
function BucketBadges({ dataset }: { dataset: DatasetOut }) {
  const buckets = sortBuckets(Object.keys(dataset.bucket_counts ?? {}));
  if (buckets.length === 0) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      {buckets.map((bucket) => (
        <span key={bucket} className="inline-flex items-center gap-1" title={bucketLabel(bucket)}>
          <BucketBadge bucket={bucket} />
          <span className="font-mono text-xs text-fg-3 tabular-nums">{dataset.bucket_counts[bucket] ?? 0}</span>
        </span>
      ))}
    </span>
  );
}

/** 分桶筛选项:选中态用 surface-3 底 */
function FilterChip({
  active,
  onClick,
  title,
  children,
}: {
  active: boolean;
  onClick: () => void;
  title?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      title={title}
      onClick={onClick}
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-sm px-2.5 text-xs font-medium whitespace-nowrap transition-colors duration-150 motion-reduce:transition-none",
        active ? "bg-surface-3 text-fg" : "text-fg-2 hover:text-fg",
      )}
    >
      {children}
    </button>
  );
}
