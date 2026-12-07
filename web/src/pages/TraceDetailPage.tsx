/** 追踪详情页:摘要条 + 左侧瀑布图 / 右侧 Span 检视器;默认选中第一个根 Span。摘要条右上角可「转成评测用例」或删除。 */

import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { ApiError, deleteTrace, getTrace } from "../api";
import type { SpanOut, TraceDetailResponse } from "../types";
import { shortId } from "../lib/format";
import { useEmbed, useMediaQuery } from "../lib/hooks";
import Inspector from "../components/Inspector";
import TraceSummary from "../components/TraceSummary";
import ToDatasetDrawer from "../components/ToDatasetDrawer";
import Waterfall from "../components/Waterfall";
import { ConfirmDialog } from "../components/Modal";
import { IconInbox, IconRefresh } from "../components/icons";
import { DetailSkeleton, EmptyState, ErrorState } from "../components/States";
import { Button, Panel } from "../components/ui";
import { withSearch } from "../components/Layout";

/** 建立 id → Span 的索引,顺便收集全部 id(刷新后判断原选中项是否还在) */
function indexSpans(spans: SpanOut[]): Map<string, SpanOut> {
  const map = new Map<string, SpanOut>();
  const visit = (list: SpanOut[]) => {
    for (const span of list) {
      map.set(span.id, span);
      visit(span.children);
    }
  };
  visit(spans);
  return map;
}

export default function TraceDetailPage() {
  const { id = "" } = useParams<{ id: string }>();
  const embed = useEmbed();
  const desktop = useMediaQuery("(min-width: 1024px)");
  const navigate = useNavigate();
  const location = useLocation();

  const [data, setData] = useState<TraceDetailResponse | null>(null);
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<ApiError | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [tick, setTick] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // 转成评测用例抽屉 / 删除二次确认
  const [convertOpen, setConvertOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    // 换了一条追踪:清掉旧内容,回到骨架屏
    if (data?.trace.id !== id) {
      setData(null);
      setPhase("loading");
    }
    let alive = true;
    setRefreshing(true);
    setRefreshError(null);
    getTrace(id)
      .then((next) => {
        if (!alive) return;
        const byId = indexSpans(next.spans);
        setData(next);
        // 刷新时尽量保留原选中项。窄屏(抽屉模式)不自动选中,免得一进页面抽屉就盖住时间线;
        // 宽屏默认选中第一个根 Span,右侧检视器不空着。
        setSelectedId((current) => {
          if (current && byId.has(current)) return current;
          return window.matchMedia("(min-width: 1024px)").matches
            ? (next.spans[0]?.id ?? null)
            : null;
        });
        setError(null);
        setPhase("ready");
      })
      .catch((e: unknown) => {
        if (!alive) return;
        const err =
          e instanceof ApiError ? e : new ApiError(e instanceof Error ? e.message : String(e), 0);
        if (data) setRefreshError(err.message);
        else {
          setError(err);
          setPhase("error");
        }
      })
      .finally(() => {
        if (alive) setRefreshing(false);
      });
    return () => {
      alive = false;
    };
    // data 只用于区分"首次加载"和"刷新",tick 变化时拿到的是最新值
  }, [id, tick]);

  // 标签页标题跟着追踪走
  useEffect(() => {
    document.title = data ? `${shortId(data.trace.id)} · AgentLens` : "AgentLens";
  }, [data]);

  // 换追踪时回到页面顶部(内嵌模式不动宿主页面的滚动)
  useEffect(() => {
    if (!embed) window.scrollTo({ top: 0 });
  }, [id, embed]);

  // 从窄屏拉宽到桌面宽度时,如果还没选中任何 Span,补选第一个
  useEffect(() => {
    if (!desktop || !data || selectedId || data.spans.length === 0) return;
    setSelectedId(data.spans[0].id);
  }, [desktop, data, selectedId]);

  const byId = useMemo(() => (data ? indexSpans(data.spans) : new Map<string, SpanOut>()), [data]);
  const selected = selectedId ? (byId.get(selectedId) ?? null) : null;
  const parent = selected?.parent_id ? (byId.get(selected.parent_id) ?? null) : null;

  const refresh = () => setTick((value) => value + 1);

  const confirmDelete = async () => {
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteTrace(id);
      // 删除成功回到列表(内嵌模式保留 ?embed=1)
      navigate(withSearch("/traces", location.search), { replace: true });
    } catch (e) {
      setDeleteError(e instanceof Error ? e.message : String(e));
      setDeleting(false);
    }
  };

  if (phase === "loading") return <DetailSkeleton />;

  if (phase === "error" || !data) {
    const notFound = error?.status === 404;
    return (
      <Panel>
        <ErrorState
          title={notFound ? "没有找到这条追踪" : "追踪加载失败"}
          message={error?.message ?? "加载失败。"}
          hint={
            notFound
              ? "追踪一般不会自己消失。检查一下链接里的 ID 是否完整。"
              : "服务端默认在 http://127.0.0.1:8000;如果换了端口,开发时用 AGENTLENS_API 指过去。"
          }
          onRetry={refresh}
          actions={
            !embed && (
              <Link
                to="/traces"
                className="inline-flex h-8 items-center rounded-md border border-line bg-surface px-3 text-sm font-medium text-fg transition-colors hover:border-line-strong hover:bg-surface-2 motion-reduce:transition-none"
              >
                返回列表
              </Link>
            )
          }
        />
      </Panel>
    );
  }

  const { trace, spans } = data;

  return (
    <div className="space-y-4">
      <h1 className="sr-only">追踪详情</h1>

      <TraceSummary
        trace={trace}
        spans={spans}
        embed={embed}
        refreshing={refreshing}
        onRefresh={refresh}
        onConvert={() => setConvertOpen(true)}
        onDelete={() => {
          setDeleteError(null);
          setDeleteOpen(true);
        }}
      />

      <ToDatasetDrawer open={convertOpen} onClose={() => setConvertOpen(false)} trace={trace} spans={spans} />
      <ConfirmDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={confirmDelete}
        busy={deleting}
        error={deleteError}
        title="删除这条追踪?"
        confirmLabel="确认删除"
        message={
          <>
            追踪 <span className="font-mono text-fg">{shortId(trace.id)}</span>
            {trace.span_count > 0 ? <> 和它的 {trace.span_count} 个 Span</> : ""}
            会被一起删除,无法恢复。已经转成评测用例的题目不受影响。
          </>
        }
      />

      {refreshError && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger-fg"
        >
          <span>刷新失败,下面显示的是上一次的数据:{refreshError}</span>
          <button
            type="button"
            onClick={refresh}
            className="ml-auto shrink-0 font-medium text-fg-2 underline-offset-2 hover:underline"
          >
            再试一次
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_clamp(320px,34%,460px)]">
        {spans.length > 0 ? (
          <Waterfall spans={spans} selectedId={selected?.id ?? null} onSelect={setSelectedId} />
        ) : (
          <Panel>
            <EmptyState
              icon={<IconInbox size={24} />}
              title="这条追踪还没有 Span"
              description="Span 要等代码块结束(with 退出)才会上报。如果刚打完点,稍等片刻再刷新。"
              actions={
                <Button onClick={refresh}>
                  <IconRefresh size={14} />
                  刷新
                </Button>
              }
            />
          </Panel>
        )}
        <Inspector span={selected} parent={parent} onClose={() => setSelectedId(null)} />
      </div>
    </div>
  );
}
