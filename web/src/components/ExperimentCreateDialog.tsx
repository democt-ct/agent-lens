/** 新建评测实验弹窗:数据集 / 名称 / 标签 / Target(Mock · HTTP(yanshu 预设)· OpenAI)/ 评分器 / 并发 / 超时。 */

import { useEffect, useState } from "react";
import { createExperiment } from "../api";
import type { DatasetOut, EvaluatorConfig, ExperimentOut, MockProfile, TargetConfig, TargetType } from "../types";
import { cookieHeader, DEFAULT_EVALUATORS, YANSHU_BODY_TEMPLATE_TEXT, YANSHU_PRESET } from "../lib/eval";
import { IconFlask } from "./icons";
import { Modal } from "./Modal";
import { Button, Segmented } from "./ui";
import { FormRow, SelectField, TextArea, TextField, Toggle } from "./forms";

/** 把文本框里的整数读出来,非法则回退 */
function readInt(text: string, fallback: number, min: number, max: number): number {
  const value = Number.parseInt(text, 10);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

interface Props {
  open: boolean;
  onClose: () => void;
  /** 已加载的数据集列表(null = 加载中) */
  datasets: DatasetOut[] | null;
  /** 打开时默认选中的数据集 */
  defaultDatasetId?: string;
  /** 可选:基于已有实验克隆/复跑配置,省去重复填 Target 与评分器 */
  cloneFrom?: ExperimentOut | null;
  onCreated: (experiment: ExperimentOut) => void;
}

export default function ExperimentCreateDialog({ open, onClose, datasets, defaultDatasetId, cloneFrom, onCreated }: Props) {
  const [datasetId, setDatasetId] = useState("");
  const [name, setName] = useState("");
  const [tag, setTag] = useState("");
  // Target
  const [targetType, setTargetType] = useState<TargetType>("mock");
  const [mockProfile, setMockProfile] = useState<MockProfile>("good");
  const [httpUrl, setHttpUrl] = useState(YANSHU_PRESET.url);
  const [httpMethod, setHttpMethod] = useState<"POST" | "GET">("POST");
  const [httpCookie, setHttpCookie] = useState("");
  const [httpOutputPath, setHttpOutputPath] = useState(YANSHU_PRESET.output_path ?? "");
  const [httpBodyTemplate, setHttpBodyTemplate] = useState(YANSHU_BODY_TEMPLATE_TEXT);
  const [openaiBaseUrl, setOpenaiBaseUrl] = useState("");
  const [openaiApiKey, setOpenaiApiKey] = useState("");
  const [openaiModel, setOpenaiModel] = useState("");
  const [openaiSystemPrompt, setOpenaiSystemPrompt] = useState("");
  // 评分器与调度
  const [evaluators, setEvaluators] = useState<EvaluatorConfig>(DEFAULT_EVALUATORS);
  const [concurrency, setConcurrency] = useState("3");
  const [timeoutSec, setTimeoutSec] = useState("120");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 每次打开:如有 cloneFrom 则预填其完整配置,否则重置默认表单
  useEffect(() => {
    if (!open) return;
    if (cloneFrom) {
      const cfg = cloneFrom.config;
      const target = cfg?.target;
      setDatasetId(cloneFrom.dataset_id);
      setName(cloneFrom.name.endsWith("· 复跑") ? cloneFrom.name : `${cloneFrom.name} · 复跑`);
      setTag(cloneFrom.tag ?? "");
      setTargetType(target?.type ?? "mock");
      setMockProfile(target?.mock_profile ?? "good");
      setHttpUrl(target?.url ?? YANSHU_PRESET.url);
      setHttpMethod(target?.method ?? "POST");
      const rawCookie = target?.headers?.Cookie ?? target?.headers?.cookie ?? "";
      setHttpCookie(rawCookie);
      setHttpOutputPath(target?.output_path ?? YANSHU_PRESET.output_path ?? "");
      setHttpBodyTemplate(
        target?.body_template ? JSON.stringify(target.body_template, null, 2) : YANSHU_BODY_TEMPLATE_TEXT,
      );
      setOpenaiBaseUrl(target?.base_url ?? "");
      setOpenaiApiKey(target?.api_key ?? "");
      setOpenaiModel(target?.model ?? "");
      setOpenaiSystemPrompt(target?.system_prompt ?? "");
      setEvaluators(cfg?.evaluators ? { ...DEFAULT_EVALUATORS, ...cfg.evaluators } : DEFAULT_EVALUATORS);
      setConcurrency(String(cfg?.concurrency ?? 3));
      setTimeoutSec(String(cfg?.timeout_sec ?? 120));
      setError(null);
      return;
    }
    setDatasetId(defaultDatasetId ?? "");
    setName("");
    setTag("");
    setTargetType("mock");
    setMockProfile("good");
    setHttpUrl(YANSHU_PRESET.url);
    setHttpMethod("POST");
    setHttpCookie("");
    setHttpOutputPath(YANSHU_PRESET.output_path ?? "");
    setHttpBodyTemplate(YANSHU_BODY_TEMPLATE_TEXT);
    setOpenaiBaseUrl("");
    setOpenaiApiKey("");
    setOpenaiModel("");
    setOpenaiSystemPrompt("");
    setEvaluators(DEFAULT_EVALUATORS);
    setConcurrency("3");
    setTimeoutSec("120");
    setError(null);
  }, [open, defaultDatasetId, cloneFrom]);

  // 数据集列表晚于弹窗到达时,补上默认选中
  useEffect(() => {
    if (!open || !datasets || datasetId) return;
    setDatasetId(defaultDatasetId && datasets.some((row) => row.id === defaultDatasetId) ? defaultDatasetId : (datasets[0]?.id ?? ""));
  }, [open, datasets, datasetId, defaultDatasetId]);

  const bodyTemplateError = (() => {
    if (targetType !== "http" || !httpBodyTemplate.trim()) return null;
    try {
      const parsed = JSON.parse(httpBodyTemplate) as unknown;
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return "请求体模板必须是 JSON 对象";
    } catch (e) {
      return `请求体模板不是合法 JSON:${e instanceof Error ? e.message : String(e)}`;
    }
    return null;
  })();

  const buildTarget = (): { target?: TargetConfig; error?: string } => {
    if (targetType === "mock") return { target: { type: "mock", mock_profile: mockProfile } };
    if (targetType === "openai") {
      if (!openaiBaseUrl.trim()) return { error: "OpenAI Target 需要填写 base_url" };
      if (!openaiModel.trim()) return { error: "OpenAI Target 需要填写模型名" };
      return {
        target: {
          type: "openai",
          base_url: openaiBaseUrl.trim(),
          api_key: openaiApiKey.trim() || undefined,
          model: openaiModel.trim(),
          system_prompt: openaiSystemPrompt.trim() || undefined,
        },
      };
    }
    if (!/^https?:\/\//i.test(httpUrl.trim())) return { error: "HTTP Target 的地址需要以 http:// 或 https:// 开头" };
    if (bodyTemplateError) return { error: bodyTemplateError };
    return {
      target: {
        type: "http",
        url: httpUrl.trim(),
        method: httpMethod,
        headers: cookieHeader(httpCookie),
        body_template: httpBodyTemplate.trim() ? (JSON.parse(httpBodyTemplate) as Record<string, unknown>) : undefined,
        output_path: httpOutputPath.trim() || undefined,
      },
    };
  };

  const submit = async () => {
    if (!datasetId) {
      setError("请选择数据集");
      return;
    }
    if (!name.trim()) {
      setError("请填写实验名称");
      return;
    }
    const built = buildTarget();
    if (built.error || !built.target) {
      setError(built.error ?? "Target 配置不完整");
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const experiment = await createExperiment({
        dataset_id: datasetId,
        name: name.trim(),
        tag: tag.trim() || undefined,
        concurrency: readInt(concurrency, 3, 1, 10),
        timeout_sec: readInt(timeoutSec, 120, 1, 3600),
        target: built.target,
        evaluators,
      });
      onCreated(experiment);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setCreating(false);
    }
  };

  const patchEvaluator = <K extends keyof EvaluatorConfig>(key: K, patch: Partial<NonNullable<EvaluatorConfig[K]>>) => {
    setEvaluators((current) => ({ ...current, [key]: { ...current[key], ...patch } }));
  };

  const patchToolMatch = (patch: Partial<NonNullable<EvaluatorConfig["tool_match"]>>) => patchEvaluator("tool_match", patch);
  const patchStepBudget = (patch: Partial<NonNullable<EvaluatorConfig["step_budget"]>>) => patchEvaluator("step_budget", patch);
  const patchLlmJudge = (patch: Partial<NonNullable<EvaluatorConfig["llm_judge"]>>) => patchEvaluator("llm_judge", patch);

  const selectedDataset = datasets?.find((row) => row.id === datasetId);

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={cloneFrom ? `复跑实验 · ${cloneFrom.name}` : "新建评测实验"}
      description={
        cloneFrom
          ? "已预填原实验的数据集、Target 与评分器配置;按需微调名称/标签后即可直接开跑。"
          : "用一批用例跑被测 Agent,按评分器打分;两个同数据集的实验可以做 A/B 对比。"
      }
      footer={
        <>
          {error && (
            <p role="alert" className="basis-full rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger-fg">
              {error}
            </p>
          )}
          <Button variant="secondary" onClick={onClose} disabled={creating}>
            取消
          </Button>
          <Button variant="primary" onClick={submit} disabled={creating || !datasetId || !name.trim()}>
            <IconFlask size={14} />
            {creating ? "创建中…" : "创建并开始运行"}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        {/* 基本信息 */}
        <section className="space-y-4">
          <h3 className="text-2xs font-semibold tracking-wide text-fg-3 uppercase">基本信息</h3>
          <FormRow>
            <SelectField
              label="数据集"
              extra="必填"
              value={datasetId}
              onChange={(event) => setDatasetId(event.target.value)}
              hint={selectedDataset ? `${selectedDataset.item_count} 条用例` : datasets === null ? "正在加载…" : undefined}
            >
              {(datasets ?? []).map((dataset) => (
                <option key={dataset.id} value={dataset.id}>
                  {dataset.name}({dataset.item_count} 条)
                </option>
              ))}
            </SelectField>
            <TextField
              label="实验名称"
              extra="必填"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="如 yanshu-MiniMax-v1"
            />
          </FormRow>
          <TextField
            label="版本标签(可选)"
            hint="如 prompt-v3、换模型;对比页用来区分两次实验。"
            value={tag}
            onChange={(event) => setTag(event.target.value)}
            placeholder="如 v1"
          />
        </section>

        {/* Target */}
        <section className="space-y-4">
          <h3 className="text-2xs font-semibold tracking-wide text-fg-3 uppercase">被测目标(Target)</h3>
          <Segmented
            label="Target 类型"
            value={targetType}
            onChange={setTargetType}
            options={[
              { value: "mock", label: "Mock" },
              { value: "http", label: "HTTP(yanshu)" },
              { value: "openai", label: "OpenAI" },
            ]}
          />

          {targetType === "mock" && (
            <>
              <p className="text-xs leading-5 text-fg-3">
                零成本回归:不调用任何外部服务,由服务端模拟不同质量的 Span 树,用来验证评分器和 A/B Diff。
              </p>
              <FormRow>
                <SelectField
                  label="模拟画像"
                  hint="good 正常 / over_retrieve 多调检索(C 桶会失败)/ hallucinate 伪造引用"
                  value={mockProfile}
                  onChange={(event) => setMockProfile(event.target.value as MockProfile)}
                >
                  <option value="good">good(按预期调用)</option>
                  <option value="over_retrieve">over_retrieve(过度检索)</option>
                  <option value="hallucinate">hallucinate(伪造引用)</option>
                </SelectField>
              </FormRow>
            </>
          )}

          {targetType === "http" && (
            <>
              <p className="text-xs leading-5 text-fg-3">
                通用 HTTP Agent 适配器,已预填 yanshu 预设:请求体里的 {"{{input}}"} 会被替换成题目,最终回答从响应的 answer 字段取。
                服务端会自动带 X-AgentLens-Trace-Id 请求头,被测 Agent 接了 SDK 就能拿到白盒 Span 树。
              </p>
              <FormRow>
                <TextField label="地址" value={httpUrl} onChange={(event) => setHttpUrl(event.target.value)} placeholder={YANSHU_PRESET.url} />
                <SelectField label="方法" value={httpMethod} onChange={(event) => setHttpMethod(event.target.value as "POST" | "GET")}>
                  <option value="POST">POST</option>
                  <option value="GET">GET</option>
                </SelectField>
              </FormRow>
              <TextArea
                label="登录 Cookie"
                hint="从浏览器开发者工具里复制请求头里的 Cookie 整行粘贴;只保存在这次实验的配置里。"
                value={httpCookie}
                onChange={(event) => setHttpCookie(event.target.value)}
                rows={2}
                placeholder="session=xxxx; csrf_token=yyyy"
                className="font-mono"
              />
              <FormRow>
                <TextField
                  label="请求体模板(JSON 对象)"
                  error={bodyTemplateError}
                  value={httpBodyTemplate}
                  onChange={(event) => setHttpBodyTemplate(event.target.value)}
                  className="font-mono"
                  hint="支持 {{input}} 占位符"
                />
                <TextField
                  label="回答字段路径(可选)"
                  value={httpOutputPath}
                  onChange={(event) => setHttpOutputPath(event.target.value)}
                  placeholder="answer"
                  hint="从响应 JSON 里取最终回答的字段名,如 answer;留空用服务端默认。"
                />
              </FormRow>
              <button
                type="button"
                onClick={() => {
                  setHttpUrl(YANSHU_PRESET.url);
                  setHttpMethod("POST");
                  setHttpOutputPath(YANSHU_PRESET.output_path ?? "");
                  setHttpBodyTemplate(YANSHU_BODY_TEMPLATE_TEXT);
                }}
                className="text-2xs font-medium text-accent hover:underline"
              >
                恢复 yanshu 预设
              </button>
            </>
          )}

          {targetType === "openai" && (
            <>
              <p className="text-xs leading-5 text-fg-3">
                直接调 OpenAI 兼容的 /chat/completions 做横向对比;没有工具轨迹,只有最终回答(轨迹类评分器会按「零工具」判)。
              </p>
              <FormRow>
                <TextField label="base_url" value={openaiBaseUrl} onChange={(event) => setOpenaiBaseUrl(event.target.value)} placeholder="https://api.openai.com/v1" className="font-mono" />
                <TextField label="模型" value={openaiModel} onChange={(event) => setOpenaiModel(event.target.value)} placeholder="gpt-4o-mini" className="font-mono" />
              </FormRow>
              <TextField
                label="api_key"
                type="password"
                value={openaiApiKey}
                onChange={(event) => setOpenaiApiKey(event.target.value)}
                placeholder="sk-…"
                hint="留空时用服务端环境变量里的配置(如果有)。"
                className="font-mono"
              />
              <TextArea
                label="system_prompt(可选)"
                value={openaiSystemPrompt}
                onChange={(event) => setOpenaiSystemPrompt(event.target.value)}
                rows={3}
                placeholder="你是 …"
              />
            </>
          )}
        </section>

        {/* 评分器 */}
        <section className="space-y-1">
          <h3 className="mb-1 text-2xs font-semibold tracking-wide text-fg-3 uppercase">评分器</h3>
          <div className="divide-y divide-line rounded-md border border-line bg-surface">
            <div className="px-3">
              <Toggle
                label="轨迹工具匹配(tool_match)"
                description="对比实际调用的工具与用例的预期工具;C 桶陷阱题要求零工具。"
                checked={evaluators.tool_match?.enabled ?? false}
                onChange={(checked) => patchToolMatch({ enabled: checked })}
              />
              {evaluators.tool_match?.enabled && (
                <div className="pb-3">
                  <SelectField
                    label="匹配方式"
                    value={evaluators.tool_match?.mode ?? "auto_by_bucket"}
                    onChange={(event) =>
                      patchToolMatch({ mode: event.target.value as "strict" | "subset" | "auto_by_bucket" })
                    }
                  >
                    <option value="auto_by_bucket">auto_by_bucket(C 桶零工具,A/B 桶子集)</option>
                    <option value="subset">subset(预期工具都出现即可)</option>
                    <option value="strict">strict(工具与顺序完全一致)</option>
                  </SelectField>
                </div>
              )}
            </div>
            <div className="px-3">
              <Toggle
                label="步数与死循环守卫(step_budget)"
                description="工具步数超过上限、或连续 3 次相同调用即判失败。"
                checked={evaluators.step_budget?.enabled ?? false}
                onChange={(checked) => patchStepBudget({ enabled: checked })}
              />
              {evaluators.step_budget?.enabled && (
                <div className="pb-3">
                  <FormRow>
                    <TextField
                      label="默认最大步数"
                      hint="用例 metadata.max_steps 优先;C 桶固定 1。"
                      type="number"
                      min={1}
                      max={50}
                      value={String(evaluators.step_budget?.default_max_steps ?? 6)}
                      onChange={(event) =>
                        patchStepBudget({ default_max_steps: readInt(event.target.value, 6, 1, 50) })
                      }
                    />
                    <SelectField
                      label="死循环检测"
                      value={evaluators.step_budget?.detect_loop === false ? "off" : "on"}
                      onChange={(event) => patchStepBudget({ detect_loop: event.target.value === "on" })}
                    >
                      <option value="on">开启</option>
                      <option value="off">关闭</option>
                    </SelectField>
                  </FormRow>
                </div>
              )}
            </div>
            <div className="px-3">
              <Toggle
                label="证据链反幻觉(hallucination)"
                description="回答里出现检索证据池中没有的引用编号 / DOI 即判失败。"
                checked={evaluators.hallucination?.enabled ?? false}
                onChange={(checked) => patchEvaluator("hallucination", { enabled: checked })}
              />
            </div>
            <div className="px-3">
              <Toggle
                label="LLM 评审(llm_judge)"
                description="按需开启,会消耗模型额度;1–5 分,达到阈值算通过。"
                checked={evaluators.llm_judge?.enabled ?? false}
                onChange={(checked) => patchLlmJudge({ enabled: checked })}
              />
              {evaluators.llm_judge?.enabled && (
                <div className="space-y-3 pb-3">
                  <FormRow>
                    <TextField
                      label="base_url(可选)"
                      value={evaluators.llm_judge?.base_url ?? ""}
                      onChange={(event) => patchLlmJudge({ base_url: event.target.value.trim() || undefined })}
                      placeholder="留空用服务端 AGENTLENS_JUDGE_BASE_URL"
                    />
                    <TextField
                      label="模型(可选)"
                      value={evaluators.llm_judge?.model ?? ""}
                      onChange={(event) => patchLlmJudge({ model: event.target.value.trim() || undefined })}
                      placeholder="留空用服务端 AGENTLENS_JUDGE_MODEL"
                    />
                  </FormRow>
                  <FormRow>
                    <TextField
                      label="api_key(可选)"
                      type="password"
                      value={evaluators.llm_judge?.api_key ?? ""}
                      onChange={(event) => patchLlmJudge({ api_key: event.target.value.trim() || undefined })}
                      placeholder="留空用服务端 AGENTLENS_JUDGE_API_KEY"
                    />
                    <TextField
                      label="通过阈值(1–5)"
                      type="number"
                      min={1}
                      max={5}
                      step={0.5}
                      value={String(evaluators.llm_judge?.pass_threshold ?? 4)}
                      onChange={(event) => {
                        const value = Number.parseFloat(event.target.value);
                        patchLlmJudge({ pass_threshold: Number.isFinite(value) ? Math.min(5, Math.max(1, value)) : 4 });
                      }}
                    />
                  </FormRow>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* 调度 */}
        <section className="space-y-4">
          <h3 className="text-2xs font-semibold tracking-wide text-fg-3 uppercase">调度</h3>
          <FormRow>
            <TextField
              label="并发数"
              hint="1–10,默认 3。HTTP Target 打真实服务时别开太大。"
              type="number"
              min={1}
              max={10}
              value={concurrency}
              onChange={(event) => setConcurrency(event.target.value)}
            />
            <TextField
              label="单题超时(秒)"
              hint="默认 120;超时的题记为 TIMEOUT。"
              type="number"
              min={1}
              max={3600}
              value={timeoutSec}
              onChange={(event) => setTimeoutSec(event.target.value)}
            />
          </FormRow>
        </section>

        <p className="text-2xs text-fg-3">
          创建后会立刻在后台开跑;可以随时取消。实验结果里每道题都带「查看执行轨迹」。
        </p>
      </div>
    </Modal>
  );
}
