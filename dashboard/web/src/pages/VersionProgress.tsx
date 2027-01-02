import { useCallback, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  Check,
  Clock3,
  GitBranch,
  Minus,
  RefreshCw,
} from "lucide-react";
import {
  api,
  errorMessage,
  type SystemStatus,
  type UpdateInfoResult,
  type UpdateResult,
} from "../lib/api";
import { usePolling } from "../lib/usePolling";
import { Card, Modal, PageHead, StaleBanner } from "../components/ui";
import { useToast } from "../components/Toast";
import "../styles/version-progress.css";

type RunState =
  | { kind: "idle" }
  | { kind: "running" }
  | { kind: "complete"; result: UpdateResult }
  | { kind: "failed"; detail: string };
type StepState = "queued" | "done" | "skipped" | "unknown" | "manual";

type PipelineStep = {
  title: string;
  detail: string;
  optional?: boolean;
  outputMarker?: string;
};

const GITHUB_PIPELINE: PipelineStep[] = [
  { title: "Fast-forward pull", detail: "git pull --ff-only" },
  { title: "Ensure dependencies", detail: "Refresh Python and TUI requirements" },
  {
    title: "Build dashboard",
    detail: "Rebuild when web files changed or dist is stale",
    optional: true,
    outputMarker: "dashboard frontend rebuilt",
  },
  { title: "Verify installation", detail: "Check imports, CLI and shipped files" },
  {
    title: "Restart dashboard",
    detail: "Only when systemd manages an active dashboard",
    optional: true,
    outputMarker: "dashboard service restarted",
  },
];

const NPM_PIPELINE: PipelineStep[] = [
  { title: "Install package", detail: "npm install -g atlas-proxy@latest" },
  { title: "Apply locally", detail: "Extract release and switch active version" },
  { title: "Verify installation", detail: "Check imports, CLI and shipped files" },
  {
    title: "Restart Atlas",
    detail: "Manual restart after update: atlas restart",
    optional: true,
  },
];

const changes = [
  {
    area: "Dashboard authentication",
    baseline:
      "TOTP replay protection and enrollment required under TLS.",
    release:
      "Password-only auth with Argon2id, session + CSRF, step-up re-auth, exponential lockout and an HMAC audit chain. TOTP and recovery-code machinery removed.",
  },
  {
    area: "Request handling",
    baseline:
      "Fail-closed non-loopback proxy binding and an inbound body cap.",
    release:
      "400-repair double-penalty fix, browser-origin mutation guards, free-tier semaphore scoping, and corrected Anthropic SSE ordering with usage.",
  },
  {
    area: "Release delivery",
    baseline:
      "npm bundles the dashboard with SHA-256 verification and rollback; WebSocket-primary chat, discovery index and one version source.",
    release: "Release workflow runs on tags.",
  },
];

function stageState(
  step: PipelineStep,
  run: RunState,
  method: string,
): StepState {
  if (run.kind === "idle" || run.kind === "running") return "queued";
  if (run.kind === "failed") return "unknown";
  if (/already up to date/i.test(run.result.output)) return "skipped";
  if (step.optional) {
    if (method === "npm" && step.title === "Restart Atlas") return "manual";
    return step.outputMarker && run.result.output.includes(step.outputMarker)
      ? "done"
      : "skipped";
  }
  return "done";
}

function StageIcon({ state }: { state: StepState }) {
  if (state === "done") return <Check size={16} aria-hidden="true" />;
  if (state === "unknown") return <AlertCircle size={16} aria-hidden="true" />;
  if (state === "skipped") return <Minus size={16} aria-hidden="true" />;
  return <Clock3 size={16} aria-hidden="true" />;
}

export default function VersionProgress() {
  const toast = useToast();
  const busyRef = useRef(false);
  const [system, setSystem] = useState<SystemStatus | null>(null);
  const [update, setUpdate] = useState<UpdateInfoResult | null>(null);
  const [loadError, setLoadError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [run, setRun] = useState<RunState>({ kind: "idle" });

  const refresh = useCallback(async () => {
    if (busyRef.current) return;
    const [systemResult, updateResult] = await Promise.allSettled([
      api.systemStatus(),
      api.updateInfo(),
    ]);
    if (systemResult.status === "fulfilled") setSystem(systemResult.value);
    if (updateResult.status === "fulfilled") setUpdate(updateResult.value);
    const failures = [systemResult, updateResult].filter(
      (result) => result.status === "rejected",
    );
    if (failures.length === 2) {
      setLoadError(errorMessage(failures[0].reason));
    } else if (failures.length === 1) {
      setLoadError(errorMessage(failures[0].reason));
    } else {
      setLoadError("");
    }
    setLoaded(true);
  }, []);

  usePolling(refresh, 30_000);

  async function runUpdate() {
    setConfirmOpen(false);
    busyRef.current = true;
    setRun({ kind: "running" });
    try {
      const result = await api.applyUpdate("");
      if (!result.ok || result.code !== 0) {
        const detail = result.output.trim() || "The updater returned an unsuccessful result.";
        setRun({ kind: "failed", detail });
        toast("Atlas update failed", "bad");
      } else {
        setRun({ kind: "complete", result });
        toast("Atlas update completed", "ok");
      }
    } catch (error: unknown) {
      const detail = errorMessage(error);
      setRun({ kind: "failed", detail });
      toast(detail, "bad");
    } finally {
      busyRef.current = false;
      await refresh();
    }
  }

  const method = update?.method;
  const steps =
    method === "npm" ? NPM_PIPELINE : method === "github" ? GITHUB_PIPELINE : [];
  const currentVersion = system?.version.dashboard || update?.current || "—";
  const runLabel =
    run.kind === "running"
      ? "Atlas updater is running"
      : run.kind === "complete"
        ? /already up to date/i.test(run.result.output)
          ? "Already up to date"
          : "Update completed"
        : run.kind === "failed"
          ? "Update failed"
          : update?.ok === false
            ? "Update check failed"
            : update?.available
              ? `${update.behind ?? 0} upstream commits available`
              : loaded && !update
                ? "Update status unavailable"
              : loaded
                ? "No update available"
                : "Checking update";

  return (
    <div className="version-progress">
      <PageHead
        title="Release comparison"
        sub="Atlas 0.5.0 to 0.6.0, alongside this installation's update state."
        actions={
          <button
            type="button"
            className="btn"
            onClick={() => void refresh()}
            disabled={run.kind === "running"}
          >
            <RefreshCw size={14} aria-hidden="true" />
            Refresh
          </button>
        }
      />

      {loadError && (system || update) && <StaleBanner message={loadError} />}

      <section className="vp-release-line" aria-label="Release comparison">
        <div className="vp-release-point">
          <span className="vp-release-version">0.5.0</span>
          <span>Previous release</span>
        </div>
        <ArrowRight className="vp-release-arrow" size={20} aria-hidden="true" />
        <div className="vp-release-point">
          <span className="vp-release-version">0.6.0</span>
          <span>Released 9 December 2026</span>
        </div>
        <div className="vp-release-source">
          Source: <code>CHANGELOG.md</code>
        </div>
      </section>

      <div className="vp-overview">
        <section className="vp-install" aria-labelledby="vp-install-title">
          <div className="vp-install-heading">
            <GitBranch size={17} aria-hidden="true" />
            <h2 id="vp-install-title">This installation</h2>
          </div>
          <div className="vp-install-version">{currentVersion}</div>
          <dl className="vp-install-details">
            <div>
              <dt>Branch</dt>
              <dd>{system?.version.branch || "—"}</dd>
            </div>
            <div>
              <dt>Commit</dt>
              <dd>{system?.version.commit || "—"}</dd>
            </div>
            <div>
              <dt>Install method</dt>
              <dd>{update?.method || "—"}</dd>
            </div>
            <div>
              <dt>Working tree</dt>
              <dd>{system ? (system.version.dirty ? "Modified" : "Clean") : "—"}</dd>
            </div>
          </dl>
        </section>

        <section className="vp-action" aria-labelledby="vp-action-title">
          <h2 id="vp-action-title">Update status</h2>
          <p
            className={`vp-status ${run.kind === "failed" ? "vp-status-failed" : ""}`}
            role="status"
            aria-live="polite"
          >
            {run.kind === "failed" && <AlertCircle size={16} aria-hidden="true" />}
            {run.kind === "complete" && <Check size={16} aria-hidden="true" />}
            {run.kind === "running" && <RefreshCw size={16} aria-hidden="true" />}
            {runLabel}
          </p>
          {update?.detail && update.ok === false && (
            <p className="vp-action-detail">{update.detail}</p>
          )}
          {run.kind === "running" && (
            <>
              <div className="vp-progress-track" aria-hidden="true">
                <span className="vp-progress-indeterminate" />
              </div>
              <p className="vp-action-detail">
                This API returns stage output when the command finishes; individual live phases are not available.
              </p>
            </>
          )}
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setConfirmOpen(true)}
            disabled={!update?.available || update.ok === false || run.kind === "running"}
          >
            Run Atlas update
          </button>
          {update && !update.available && update.ok !== false && (
            <p className="vp-action-detail">
              {loaded ? "The updater reports no pending upstream commits." : "Checking upstream…"}
            </p>
          )}
        </section>
      </div>

      <Card
        title="Update pipeline"
        sub={
          method === "npm"
            ? "npm install path"
            : method === "github"
              ? "Git checkout path"
              : "Install method unavailable"
        }
      >
        <ol
          className={`vp-pipeline vp-pipeline-${steps.length}`}
          aria-label={`${method || "unknown"} update pipeline`}
        >
          {steps.map((step, index) => {
            const state = stageState(step, run, method || "");
            const stateLabel =
              state === "done"
                ? "Completed"
                : state === "skipped"
                  ? "Not needed"
                  : state === "unknown"
                    ? "Stage not reported"
                    : state === "manual"
                      ? "Manual step"
                    : "Expected";
            return (
              <li className={`vp-step vp-step-${state}`} key={step.title}>
                <div className="vp-step-top">
                  <span className="vp-step-index">{index + 1}</span>
                  <StageIcon state={state} />
                </div>
                <h3>{step.title}</h3>
                <p>{step.detail}</p>
                <span className="vp-step-state">{stateLabel}</span>
              </li>
            );
          })}
        </ol>
        {!steps.length && (
          <p className="vp-pipeline-note">
            Pipeline details are unavailable until the updater identifies this installation.
          </p>
        )}
        {run.kind === "failed" && (
          <div className="vp-run-output vp-run-error" role="alert">
            <strong>{runLabel}</strong>
            <pre>{run.detail}</pre>
            <p>The API did not identify which individual stage failed. Check the dashboard log before retrying.</p>
          </div>
        )}
        {run.kind === "complete" && (
          <div className="vp-run-output" role="status">
            <strong>{runLabel}</strong>
            <pre>{run.result.output}</pre>
            <p>The updater does not restart the proxy. Run <code>atlas restart</code> when ready.</p>
          </div>
        )}
        {run.kind === "running" && (
          <p className="vp-pipeline-note">
            Pipeline is in progress. Stage-by-stage progress will appear when the updater returns its output.
          </p>
        )}
        {run.kind === "idle" && (
          <p className="vp-pipeline-note">
            The stages below come from the updater implementation. Conditional steps are marked when the run finishes.
          </p>
        )}
      </Card>

      <Card
        title="What changed"
        sub="Release notes compared with the 0.5.0 baseline"
      >
        <div className="vp-table-wrap">
          <table className="vp-comparison">
            <thead>
              <tr>
                <th scope="col">Area</th>
                <th scope="col">0.5.0</th>
                <th scope="col">0.6.0</th>
              </tr>
            </thead>
            <tbody>
              {changes.map((change) => (
                <tr key={change.area}>
                  <th scope="row">{change.area}</th>
                  <td>{change.baseline}</td>
                  <td>{change.release}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <p className="vp-footnote">
        Release features are transcribed from the repository changelog. Current version and update availability come from the authenticated system API.
      </p>

      {confirmOpen && (
        <Modal
          title="Run Atlas update?"
          onClose={() => setConfirmOpen(false)}
          actions={
            <>
              <button type="button" className="btn" onClick={() => setConfirmOpen(false)}>
                Cancel
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void runUpdate()}>
                Run update
              </button>
            </>
          }
        >
          <p>
            This runs the {method === "npm" ? "npm" : "Git"} update path shown above, verifies the installation and preserves user data. Atlas does not restart the proxy automatically.
          </p>
        </Modal>
      )}
    </div>
  );
}
