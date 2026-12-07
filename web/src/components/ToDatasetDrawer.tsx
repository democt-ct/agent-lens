/** 转成评测用例:右侧轻抽屉。预填用户问题与 Span 树里的工具名(可改),选数据集 + 分桶后保存。 */

import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { createDataset, listDatasets, traceToDatasetItem } from "../api";
import type { DatasetItemOut, DatasetOut, SpanOut, TraceOut } from "../types";
import { bucketLabel, DEFAULT_BUCKETS, extractToolNames } from "../lib/eval";
import { Drawer } from "./Drawer";
import { IconArrowRight, IconCircleCheck, IconPlus } from "./icons";
import { FormRow, SelectField, TextArea, TextField } from "./forms";
import { TagInput } from "./TagInput";
import { Button } from "./ui";

/** 下拉里「自定义…」的占位值 */
const CUSTOM = "__custom__";
const DEFAULT_BEHAVIOR = "normal_answer";

const errorMessage = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

interface Props {
  open: boolean;
  onClose: () => void;
  trace: TraceOut;
  spans: SpanOut[];
}

export default function ToDatasetDrawer({ open, onClose, trace, spans }: Props) {
  const [input, setInput] = useState("");
  const [tools, setTools] = useState<string[]>([]);
  const [datasets, setDatasets] = useState<DatasetOut[] | null>(null);
  const [datasetsError, setDatasetsError] = useState<string | null>(null);
  const [datasetId, setDatasetId] = useState("");
  const [bucket, setBucket] = useState<string>(DEFAULT_BUCKETS[0]);
  const [customBucket, setCustomBucket] = useState("");
  const [behavior, setBehavior] = useState(DEFAULT_BEHAVIOR);
  const [customBehavior, setCustomBehavior] = useState("");
  /** 用户是否手动改过「预期行为」;没改过就跟着分桶给默认值 */
  const [behaviorTouched, setBehaviorTouched] = useState(false);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<DatasetItemOut | null>(null);
  // 抽屉里顺手新建数据集
  const [showNew, setShowNew] = useState(false);
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);

  const loadDatasets = () => {
    setDatasets(null);
    setDatasetsError(null);
    let alive = true;
    listDatasets()
      .then((list) => {
        if (!alive) return;
        setDatasets(list);
        setDatasetId((current) =>
          list.some((dataset) => dataset.id === current) ? current : (list[0]?.id ?? ""),
        );
      })
      .catch((e: unknown) => {
        if (alive) setDatasetsError(errorMessage(e));
      });
    return () => {
      alive = false;
    };
  };

  // 每次打开:按这条追踪重新预填,并刷新数据集列表
  useEffect(() => {
    if (!open) return;
    setInput(trace.user_query ?? "");
    setTools(extractToolNames(spans));
    setBucket(DEFAULT_BUCKETS[0]);
    setCustomBucket("");
    setBehavior(DEFAULT_BEHAVIOR);
    setBehaviorTouched(false);
    setCustomBehavior("");
    setNote("");
    setError(null);
    setSaved(null);
    setShowNew(false);
    setNewName("");
    const cancel = loadDatasets();
    return cancel;
    // 只在打开 / 换追踪时重置;trace.user_query 与 spans 在打开那一刻读取即可
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, trace.id]);

  const onBucketChange = (next: string) => {
    setBucket(next);
    // 没手动改过行为时:C 桶陷阱题默认应「拒答」,其余桶默认正常回答
    if (behaviorTouched) return;
    if (next.startsWith("C")) setBehavior("refusal");
    else if (behavior === "refusal") setBehavior(DEFAULT_BEHAVIOR);
  };

  const onBehaviorChange = (next: string) => {
    setBehaviorTouched(true);
    setBehavior(next);
  };

  const bucketValue = bucket === CUSTOM ? customBucket.trim() : bucket;
  const behaviorValue =
    behavior === CUSTOM ? customBehavior.trim() || null : behavior === "" ? null : behavior;
  const canSave = Boolean(datasetId && input.trim() && bucketValue) && !saving;

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    setError(null);
    try {
      const item = await traceToDatasetItem(trace.id, {
        dataset_id: datasetId,
        bucket: bucketValue,
        expected_tools: tools,
        expected_behavior: behaviorValue,
        note: note.trim() || null,
      });
      setSaved(item);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const createNew = async () => {
    const name = newName.trim();
    if (!name) return;
    setCreating(true);
    setError(null);
    try {
      const dataset = await createDataset({ name, project_id: trace.project_id });
      setDatasets((current) => [...(current ?? []), dataset]);
      setDatasetId(dataset.id);
      setNewName("");
      setShowNew(false);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setCreating(false);
    }
  };

  const savedDataset = saved ? datasets?.find((dataset) => dataset.id === saved.dataset_id) : undefined;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="转成评测用例"
      description="把这次真实对话沉淀成数据集里的一道题,下次改 Prompt / 换模型就能回归验证。"
      footer={
        saved ? (
          <>
            <Button variant="secondary" onClick={onClose}>
              完成
            </Button>
            <Link
              to={`/datasets/${saved.dataset_id}`}
              className="inline-flex h-8 items-center gap-1 rounded-md bg-accent px-3 text-sm font-medium text-accent-fg transition-colors hover:bg-accent-hover active:translate-y-px motion-reduce:transition-none motion-reduce:active:translate-y-0"
            >
              查看数据集
              <IconArrowRight size={14} />
            </Link>
          </>
        ) : (
          <>
            {error && (
              <p role="alert" className="basis-full rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger-fg">
                保存失败:{error}
              </p>
            )}
            <Button variant="secondary" onClick={onClose} disabled={saving}>
              取消
            </Button>
            <Button variant="primary" onClick={save} disabled={!canSave}>
              {saving ? "保存中…" : "保存到数据集"}
            </Button>
          </>
        )
      }
    >
      {saved ? (
        <div className="flex flex-col items-center py-8 text-center">
          <div className="flex size-12 items-center justify-center rounded-full bg-ok-soft text-ok">
            <IconCircleCheck size={24} />
          </div>
          <h3 className="mt-4 text-base font-semibold text-fg">已保存到「{savedDataset?.name ?? "数据集"}」</h3>
          <p className="mt-1 text-xs text-fg-3">
            分桶 <span className="font-mono text-fg-2">{bucketLabel(saved.bucket)}</span> · 预期行为{" "}
            <span className="font-mono text-fg-2">{saved.expected_behavior ?? "-"}</span>
          </p>
          <p className="mt-4 w-full max-w-md rounded-md border border-line bg-surface-2 px-3 py-2 text-left text-xs leading-5 break-words text-fg-2">
            {saved.input}
          </p>
          {saved.expected_tools.length > 0 && (
            <div className="mt-2 flex max-w-md flex-wrap justify-center gap-1">
              {saved.expected_tools.map((tool) => (
                <span key={tool} className="rounded-sm bg-surface-3 px-1.5 py-0.5 font-mono text-2xs text-fg-2">
                  {tool}
                </span>
              ))}
            </div>
          )}
          <p className="mt-4 text-2xs text-fg-3">来源追踪 ID 会自动写进用例的 metadata,便于回溯。</p>
        </div>
      ) : (
        <div className="space-y-5">
          <TextArea
            label="用户问题"
            hint="会作为用例的输入(input),可以按评测需要改写。"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            rows={4}
            placeholder="这条追踪没有记录用户问题,请手动填写题目"
          />

          <div>
            <div className="mb-1.5 flex items-baseline justify-between gap-2">
              <span className="text-xs font-medium text-fg-2">预期工具</span>
              <span className="text-2xs text-fg-3">{tools.length > 0 ? `${tools.length} 个` : "留空表示不应调用任何工具"}</span>
            </div>
            <TagInput value={tools} onChange={setTools} placeholder="从下面的工具 / 检索 Span 自动提取,可增删" />
            <p className="mt-1 text-2xs leading-4 text-fg-3">
              已按调用顺序从这条追踪的 tool / retrieval Span 提取(同名只保留一次)。C 桶陷阱题请清空。
            </p>
          </div>

          <div className="space-y-2">
            {datasets === null && !datasetsError && (
              <p className="text-xs text-fg-3">正在加载数据集…</p>
            )}
            {datasetsError && (
              <div role="alert" className="rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger-fg">
                数据集列表加载失败:{datasetsError}
                <button type="button" onClick={loadDatasets} className="ml-2 font-medium underline-offset-2 hover:underline">
                  重试
                </button>
              </div>
            )}
            {datasets !== null && (
              <>
                {datasets.length === 0 ? (
                  <div className="rounded-md border border-dashed border-line px-3 py-3 text-xs text-fg-2">
                    还没有数据集。先在下面建一个,再保存。
                  </div>
                ) : (
                  <SelectField label="目标数据集" value={datasetId} onChange={(event) => setDatasetId(event.target.value)}>
                    {datasets.map((dataset) => (
                      <option key={dataset.id} value={dataset.id}>
                        {dataset.name}({dataset.item_count} 条)
                      </option>
                    ))}
                  </SelectField>
                )}
                {showNew || datasets.length === 0 ? (
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      aria-label="新数据集名称"
                      value={newName}
                      onChange={(event) => setNewName(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") void createNew();
                      }}
                      placeholder="新数据集名称,如 yanshu-70"
                      className="h-8 min-w-0 flex-1 rounded-md border border-line bg-surface px-2.5 text-sm text-fg transition-colors placeholder:text-fg-3 hover:border-line-strong focus:border-accent focus:ring-2 focus:ring-accent/25 focus:outline-none motion-reduce:transition-none"
                    />
                    <Button size="sm" variant="secondary" onClick={createNew} disabled={creating || !newName.trim()}>
                      {creating ? "创建中…" : "创建"}
                    </Button>
                    {showNew && datasets.length > 0 && (
                      <Button size="sm" variant="ghost" onClick={() => setShowNew(false)} disabled={creating}>
                        取消
                      </Button>
                    )}
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setShowNew(true)}
                    className="inline-flex items-center gap-1 text-2xs font-medium text-accent hover:underline"
                  >
                    <IconPlus size={12} />
                    新建一个数据集
                  </button>
                )}
              </>
            )}
          </div>

          <FormRow>
            <SelectField
              label="分桶"
              hint="A 单工具 / B 多步 / C 陷阱题(应少调或不调工具);也可自定义。"
              value={bucket}
              onChange={(event) => onBucketChange(event.target.value)}
            >
              {DEFAULT_BUCKETS.map((name) => (
                <option key={name} value={name}>
                  {bucketLabel(name)}
                </option>
              ))}
              <option value={CUSTOM}>自定义…</option>
            </SelectField>
            <SelectField
              label="预期行为"
              hint="normal_answer 正常回答 / refusal 应拒答;可自定义描述。"
              value={behavior}
              onChange={(event) => onBehaviorChange(event.target.value)}
            >
              <option value={DEFAULT_BEHAVIOR}>normal_answer(正常回答)</option>
              <option value="refusal">refusal(应拒答)</option>
              <option value={CUSTOM}>自定义…</option>
            </SelectField>
            {bucket === CUSTOM && (
              <TextField
                label="自定义分桶名"
                value={customBucket}
                onChange={(event) => setCustomBucket(event.target.value)}
                placeholder="如 D_clarify"
              />
            )}
            {behavior === CUSTOM && (
              <TextField
                label="自定义预期行为"
                value={customBehavior}
                onChange={(event) => setCustomBehavior(event.target.value)}
                placeholder="如 ask_clarification"
              />
            )}
          </FormRow>

          <TextField
            label="备注(可选)"
            hint="写进用例的 metadata.note,只给人看。"
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder="如:患者问用药禁忌,agent 正确拒答并建议就医"
          />
        </div>
      )}
    </Drawer>
  );
}
