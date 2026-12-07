/** 数据集列表页:新建数据集、分桶数量徽标、进入详情。 */

import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { createDataset, deleteDataset, listDatasets } from "../api";
import type { DatasetOut } from "../types";
import { formatTime } from "../lib/format";
import { sortBuckets } from "../lib/eval";
import { BucketBadge } from "../components/Badge";
import { IconArrowRight, IconDatabase, IconPlus, IconRefresh, IconTrash } from "../components/icons";
import { withSearch } from "../components/Layout";
import { ConfirmDialog, Modal } from "../components/Modal";
import { EmptyState, ErrorState, LoadingBar, TableSkeleton } from "../components/States";
import { Button, Panel } from "../components/ui";
import { TextArea, TextField } from "../components/forms";

/** 列宽(px):名称(自适应)/ 用例数 / 分桶(自适应)/ 项目 / 创建时间 / 操作 */
const COLS: Array<number | undefined> = [undefined, 88, undefined, 150, 170, 96];
const TH = "h-9 px-3 text-left text-2xs font-medium text-fg-3 whitespace-nowrap";
const TD = "px-3 py-2.5 align-middle";

export default function DatasetsPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const [datasets, setDatasets] = useState<DatasetOut[]>([]);
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [reloading, setReloading] = useState(false);
  // 新建数据集弹窗
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newProject, setNewProject] = useState("default");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  // 删除
  const [pendingDelete, setPendingDelete] = useState<DatasetOut | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    document.title = "数据集 · AgentLens";
  }, []);

  useEffect(() => {
    let alive = true;
    setReloading(tick > 0);
    listDatasets()
      .then((list) => {
        if (!alive) return;
        setDatasets(list);
        setPhase("ready");
        setError(null);
      })
      .catch((e: unknown) => {
        if (!alive) return;
        setError(e instanceof Error ? e.message : String(e));
        setPhase("error");
      })
      .finally(() => {
        if (alive) setReloading(false);
      });
    return () => {
      alive = false;
    };
  }, [tick]);

  const reload = () => setTick((value) => value + 1);

  const submitCreate = async () => {
    const name = newName.trim();
    if (!name) {
      setCreateError("请填写数据集名称");
      return;
    }
    setCreating(true);
    setCreateError(null);
    try {
      const dataset = await createDataset({
        name,
        description: newDescription.trim() || null,
        project_id: newProject.trim() || "default",
      });
      setCreateOpen(false);
      setNewName("");
      setNewDescription("");
      // 建好直接进详情,顺手导入用例
      navigate(withSearch(`/datasets/${dataset.id}`, location.search));
    } catch (e) {
      setCreateError(e instanceof Error ? e.message : String(e));
    } finally {
      setCreating(false);
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteDataset(pendingDelete.id);
      setPendingDelete(null);
      reload();
    } catch (e) {
      setDeleteError(e instanceof Error ? e.message : String(e));
    } finally {
      setDeleting(false);
    }
  };

  const openCreate = () => {
    setCreateError(null);
    setCreateOpen(true);
  };

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-fg">数据集</h1>
          <p className="mt-0.5 text-xs text-fg-3 tabular-nums">
            {phase === "ready" ? `共 ${datasets.length} 个数据集` : "评测题目的集合,按分桶组织"}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button onClick={reload} disabled={reloading}>
            <IconRefresh size={14} className={reloading ? "animate-spin motion-reduce:animate-none" : undefined} />
            刷新
          </Button>
          <Button variant="primary" onClick={openCreate}>
            <IconPlus size={14} />
            新建数据集
          </Button>
        </div>
      </div>

      <Panel className="overflow-hidden">
        {reloading && <LoadingBar />}
        {phase === "loading" ? (
          <TableSkeleton cols={6} label="正在加载数据集" />
        ) : phase === "error" ? (
          <ErrorState
            title="数据集加载失败"
            message={error ?? "加载失败。"}
            hint="服务端默认在 http://127.0.0.1:8000;如果换了端口,开发时用 AGENTLENS_API 指过去。"
            onRetry={reload}
          />
        ) : datasets.length === 0 ? (
          <EmptyState
            icon={<IconDatabase size={24} />}
            title="还没有数据集"
            description="数据集里放的是评测题目。可以新建一个再批量导入,也可以在追踪详情页点「转成评测用例」把真实对话沉淀进来。"
            actions={
              <>
                <Button variant="primary" onClick={openCreate}>
                  <IconPlus size={14} />
                  新建数据集
                </Button>
                <Link
                  to={withSearch("/traces", location.search)}
                  className="inline-flex h-8 items-center gap-1 rounded-md border border-line bg-surface px-3 text-sm font-medium text-fg transition-colors hover:border-line-strong hover:bg-surface-2 motion-reduce:transition-none"
                >
                  去追踪列表挑一条
                  <IconArrowRight size={14} />
                </Link>
              </>
            }
          />
        ) : (
          <>
            <p className="border-b border-line px-3 py-1.5 text-2xs text-fg-3 xl:hidden">
              列比较多,左右滑动可以看完整的一行
            </p>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[900px] table-fixed text-sm">
                <colgroup>
                  {COLS.map((width, index) =>
                    width ? <col key={index} style={{ width }} /> : <col key={index} />,
                  )}
                </colgroup>
                <thead>
                  <tr className="border-b border-line bg-surface-2/60">
                    <th scope="col" className={TH}>名称</th>
                    <th scope="col" className={`${TH} text-right`}>用例数</th>
                    <th scope="col" className={TH}>分桶</th>
                    <th scope="col" className={TH}>项目</th>
                    <th scope="col" className={TH}>创建时间</th>
                    <th scope="col" className={`${TH} text-right`}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {datasets.map((dataset) => {
                    const buckets = sortBuckets(Object.keys(dataset.bucket_counts ?? {}));
                    return (
                      <tr
                        key={dataset.id}
                        onClick={(event) => {
                          if ((event.target as HTMLElement).closest("a, button")) return;
                          navigate(withSearch(`/datasets/${dataset.id}`, location.search));
                        }}
                        className="group border-b border-line transition-colors duration-100 last:border-b-0 hover:bg-surface-2 focus-within:bg-accent-soft motion-reduce:transition-none"
                      >
                        <td className={TD}>
                          <Link
                            to={withSearch(`/datasets/${dataset.id}`, location.search)}
                            className="font-medium text-fg outline-none hover:text-accent"
                          >
                            {dataset.name}
                          </Link>
                          {dataset.description && (
                            <p className="mt-0.5 truncate text-xs text-fg-3" title={dataset.description}>
                              {dataset.description}
                            </p>
                          )}
                        </td>
                        <td className={`${TD} text-right font-mono text-fg-2 tabular-nums`}>{dataset.item_count}</td>
                        <td className={`${TD}`}>
                          {buckets.length === 0 ? (
                            <span className="text-xs text-fg-3">还没有用例</span>
                          ) : (
                            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                              {buckets.map((bucket) => (
                                <span key={bucket} className="inline-flex items-center gap-1">
                                  <BucketBadge bucket={bucket} />
                                  <span className="font-mono text-xs text-fg-2 tabular-nums">
                                    {dataset.bucket_counts[bucket] ?? 0}
                                  </span>
                                </span>
                              ))}
                            </span>
                          )}
                        </td>
                        <td className={`${TD} truncate font-mono text-xs text-fg-3`} title={dataset.project_id}>
                          {dataset.project_id}
                        </td>
                        <td className={`${TD} text-xs text-fg-3`}>
                          <time dateTime={dataset.created_at} className="font-mono tabular-nums">
                            {formatTime(dataset.created_at)}
                          </time>
                        </td>
                        <td className={`${TD} text-right`}>
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={`删除数据集 ${dataset.name}`}
                            title="删除数据集(连同全部用例)"
                            onClick={() => {
                              setDeleteError(null);
                              setPendingDelete(dataset);
                            }}
                            className="text-danger-fg hover:bg-danger-soft hover:text-danger-fg"
                          >
                            <IconTrash size={14} />
                            删除
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Panel>

      {/* 新建数据集 */}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="新建数据集"
        description="一个数据集对应一套评测题目;建好后可以批量导入,或从追踪详情页一条条转进来。"
        footer={
          <>
            {createError && (
              <p role="alert" className="basis-full rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger-fg">
                {createError}
              </p>
            )}
            <Button variant="secondary" onClick={() => setCreateOpen(false)} disabled={creating}>
              取消
            </Button>
            <Button variant="primary" onClick={submitCreate} disabled={creating || !newName.trim()}>
              {creating ? "创建中…" : "创建并进入"}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <TextField
            label="名称"
            extra="必填"
            value={newName}
            onChange={(event) => setNewName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void submitCreate();
            }}
            placeholder="如 yanshu-70、patient-agent-回归集"
            autoFocus
          />
          <TextArea
            label="说明(可选)"
            value={newDescription}
            onChange={(event) => setNewDescription(event.target.value)}
            rows={3}
            placeholder="这批题考察什么、来源是哪里"
          />
          <TextField
            label="所属项目"
            hint="与追踪的 project_id 对应,默认 default。"
            value={newProject}
            onChange={(event) => setNewProject(event.target.value)}
          />
        </div>
      </Modal>

      <ConfirmDialog
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        onConfirm={confirmDelete}
        busy={deleting}
        error={deleteError}
        title="删除这个数据集?"
        confirmLabel="确认删除"
        message={
          <>
            「{pendingDelete?.name}」和它的 {pendingDelete?.item_count ?? 0} 条用例会被一起删除,无法恢复;
            已经跑过的实验与追踪不受影响。
          </>
        }
      />
    </div>
  );
}
