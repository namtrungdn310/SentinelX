import { useId, useState } from "react";
import { ArrowRight, Check, Server, X } from "lucide-react";
import type { Node, Project } from "../types";
import { createEnrollmentToken, createNode } from "../api";
import { getDefaultAgentControllerUrl } from "../agentInstall";
import { isValidIpLiteral } from "../presentation";
import { AgentInstallSection } from "./AgentInstallSection";
import { Modal } from "./Modal";
import { useAgentBundleInfo } from "./useAgentBundleInfo";

interface Props {
  projects: Project[];
  selectedProjectId: string | null;
  isOpen: boolean;
  onClose: () => void;
  onNodeCreated: (node: Node) => void;
}
export function AddNodeModal({
  projects,
  selectedProjectId,
  isOpen,
  onClose,
  onNodeCreated,
}: Props) {
  const id = useId();
  const [projectId, setProjectId] = useState(
    selectedProjectId || projects[0]?.id || "",
  );
  const [hostname, setHostname] = useState("");
  const [ipAddress, setIpAddress] = useState("");
  const [ipError, setIpError] = useState<string | null>(null);
  const [controllerUrl, setControllerUrl] = useState(getDefaultAgentControllerUrl);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdNode, setCreatedNode] = useState<Node | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const { bundleInfo, bundleLoading } = useAgentBundleInfo(isOpen);

  if (!isOpen) return null;
  const close = () => {
    if (!loading) onClose();
  };
  const issueToken = async (nodeId: string) => {
    try {
      setLoading(true);
      setError(null);
      setToken(await createEnrollmentToken(nodeId, 24));
    } catch {
      setError(
        "Máy chủ đã được tạo nhưng chưa cấp được token. Bấm “Thử cấp token” để tiếp tục.",
      );
    } finally {
      setLoading(false);
    }
  };
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const targetProjectId = selectedProjectId || projectId;
    const trimmedHost = hostname.trim();
    const trimmedIp = ipAddress.trim();
    if (!trimmedHost || !trimmedIp || !targetProjectId) return;
    if (!isValidIpLiteral(trimmedIp)) {
      setIpError("Địa chỉ IP không hợp lệ (ví dụ: 192.168.1.15, 100.64.0.12 hoặc fd00::1).");
      return;
    }
    setIpError(null);
    setLoading(true);
    setError(null);
    try {
      const node: Node = await createNode(
        targetProjectId,
        trimmedHost,
        trimmedIp,
      );
      setCreatedNode(node);
      onNodeCreated(node);
      await issueToken(node.id);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Chưa thể đăng ký máy chủ. Kiểm tra kết nối và thử lại.",
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal onClose={close} labelledBy={`${id}-title`}>
      <div className="modal-header">
        <div>
          <span className="modal-eyebrow">
            <Server size={15} /> {createdNode ? "Bước 2 · Kết nối Agent" : "Bước 1 · Thông tin máy chủ"}
          </span>
          <h2 id={`${id}-title`}>
            {createdNode ? "Đã đăng ký máy chủ" : "Đăng ký máy chủ"}
          </h2>
        </div>
        <button
          className="icon-button"
          aria-label="Đóng đăng ký máy chủ"
          onClick={close}
          disabled={loading}
        >
          <X size={19} />
        </button>
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {!createdNode ? (
        <form onSubmit={submit}>
          <div className="modal-body">
            {!selectedProjectId && (
              <div className="form-group">
                <label htmlFor={`${id}-project`}>
                  Dự án quản lý <span aria-hidden="true">*</span>
                </label>
                <select
                  id={`${id}-project`}
                  className="form-input"
                  value={projectId}
                  onChange={(event) => setProjectId(event.target.value)}
                  required
                  disabled={loading}
                >
                  <option value="" disabled>
                    Chọn một dự án
                  </option>
                  {projects.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="form-group">
              <label htmlFor={`${id}-hostname`}>
                Tên máy chủ <span aria-hidden="true">*</span>
              </label>
              <input
                data-autofocus
                id={`${id}-hostname`}
                className="form-input"
                placeholder="backend-01"
                value={hostname}
                onChange={(event) => setHostname(event.target.value)}
                required
                pattern={".*\\S.*"}
                maxLength={36}
                disabled={loading}
              />
            </div>
            <div className="form-group">
              <label htmlFor={`${id}-ip`}>
                Địa chỉ IP <span aria-hidden="true">*</span>
              </label>
              <input
                id={`${id}-ip`}
                className="form-input font-mono"
                placeholder="192.168.1.15"
                value={ipAddress}
                onChange={(event) => {
                  const nextVal = event.target.value;
                  setIpAddress(nextVal);
                  if (ipError && isValidIpLiteral(nextVal.trim())) {
                    setIpError(null);
                  }
                }}
                onBlur={() => {
                  const trimmed = ipAddress.trim();
                  if (trimmed && !isValidIpLiteral(trimmed)) {
                    setIpError("Địa chỉ IP không hợp lệ (ví dụ: 192.168.1.15, 100.64.0.12 hoặc fd00::1).");
                  }
                }}
                aria-invalid={Boolean(ipError)}
                aria-describedby={ipError ? `${id}-ip-error` : undefined}
                required
                pattern={".*\\S.*"}
                minLength={2}
                maxLength={45}
                disabled={loading}
              />
              {ipError && (
                <p id={`${id}-ip-error`} className="form-error" role="alert">
                  {ipError}
                </p>
              )}
            </div>
            <div className="form-group">
              <label htmlFor={`${id}-url`}>Controller URL</label>
              <input
                id={`${id}-url`}
                className="form-input font-mono"
                type="url"
                value={controllerUrl}
                onChange={(event) => setControllerUrl(event.target.value)}
                required
                disabled={loading}
              />
              <small className="field-hint">
                Địa chỉ IP hoặc URL của Controller mà Agent trên Linux sẽ gửi dữ liệu về (mặc định cổng 8000).
              </small>
            </div>
            {!projects.length && (
              <p className="form-error">
                Hệ thống chưa có dự án. Tạo dự án trên Controller trước khi thêm
                máy chủ.
              </p>
            )}
          </div>
          <div className="modal-actions">
            <button
              type="button"
              className="btn btn-outline"
              onClick={close}
              disabled={loading}
            >
              Hủy
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={loading || !projects.length}
            >
              {loading ? "Đang đăng ký…" : "Đăng ký & cấp token"}
              <ArrowRight size={15} />
            </button>
          </div>
        </form>
      ) : (
        <>
          <div className="modal-body">
            <div className="success-note">
              <Check size={20} />
              <div>
                <strong>{createdNode.hostname}</strong>
                <p>Đã đăng ký máy chủ với Controller.</p>
              </div>
            </div>
            {createdNode && token && (
              <AgentInstallSection
                nodeId={createdNode.id}
                token={token}
                controllerUrl={controllerUrl}
                onControllerUrlChange={setControllerUrl}
                bundleInfo={bundleInfo}
                bundleLoading={bundleLoading}
              />
            )}
            {!token && (
              <button
                className="btn btn-outline"
                onClick={() => void issueToken(createdNode.id)}
                disabled={loading}
              >
                {loading ? "Đang cấp token…" : "Thử cấp token"}
              </button>
            )}
          </div>
          <div className="modal-actions">
            <button
              className="btn btn-primary"
              onClick={close}
              disabled={loading}
            >
              Hoàn tất <Check size={15} />
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
