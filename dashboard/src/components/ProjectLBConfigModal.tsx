import { useId, useState } from "react";
import { ArrowLeftRight, Settings2, X } from "lucide-react";
import { defaultProjectLBConfig } from "../api";
import { editLB, lbFormState, type LBDraft } from "../lbDraft";
import type { Project, ProjectUpdate } from "../types";
import { Modal } from "./Modal";
import { ProjectLBTechnicalFields } from "./ProjectLBFields";

interface Props {
  isOpen: boolean;
  project: Project | null;
  mode?: "lb" | "project";
  onClose: () => void;
  pathOverrides?: number;
  onSave: (projectId: string, payload: ProjectUpdate) => Promise<void>;
}

export function ProjectLBConfigModal({
  isOpen,
  project,
  mode = "lb",
  pathOverrides = 0,
  onClose,
  onSave,
}: Props) {
  const id = useId();
  const [name, setName] = useState(project?.name ?? "");
  const [description, setDescription] = useState(project?.description ?? "");
  const [draft, setDraft] = useState<LBDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen || !project) return null;

  const isProjectMode = mode === "project";
  const current = project.load_balancer ?? defaultProjectLBConfig();
  const { value, conflict, validPath, canSave } = lbFormState(draft, current);
  const blocked = saving || (isProjectMode ? !name.trim() : !canSave);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (blocked) return;
    setSaving(true);
    setError(null);
    try {
      if (isProjectMode) {
        await onSave(project.id, {
          name: name.trim(),
          description: description.trim() ? description.trim() : null,
        });
      } else {
        await onSave(project.id, {
          load_balancer: value,
          expected_load_balancer: draft?.original,
        });
      }
      onClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Không lưu được cấu hình",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      onClose={() => {
        if (!saving) onClose();
      }}
      labelledBy={`${id}-title`}
      className={isProjectMode ? "add-project-modal" : "lb-config-modal"}
    >
      <div className="modal-header">
        <div>
          <span className="modal-eyebrow">
            {isProjectMode ? (
              <>
                <Settings2 size={15} /> Thông tin dự án
              </>
            ) : (
              <>
                <ArrowLeftRight size={15} /> {project.name}
              </>
            )}
          </span>
          <h2 id={`${id}-title`}>{isProjectMode ? project.name : "Cấu hình cân bằng tải"}</h2>
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label="Đóng cấu hình"
          onClick={onClose}
          disabled={saving}
        >
          <X size={16} />
        </button>
      </div>

      <form onSubmit={handleSubmit} className="project-form">
        {conflict && !saving ? (
          <div className="lb-conflict" role="alert">
            <span>Cấu hình đã thay đổi ở phiên khác. Tải bản mới sẽ bỏ các chỉnh sửa chưa lưu.</span>
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => { setDraft(null); setError(null); }}
            >
              Tải bản mới
            </button>
          </div>
        ) : error && (
          <div className="feedback-banner feedback-error" role="alert">
            <span>{error}</span>
          </div>
        )}
        <div className="modal-body">
          {isProjectMode ? (
            <>
              <div className="form-group">
                <label htmlFor={`${id}-edit-name`}>Tên dự án *</label>
                <input
                  id={`${id}-edit-name`}
                  type="text"
                  className="form-input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  disabled={saving}
                  required
                />
              </div>

              <div className="form-group">
                <label htmlFor={`${id}-edit-desc`}>Mô tả</label>
                <textarea
                  id={`${id}-edit-desc`}
                  className="form-input"
                  rows={3}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  disabled={saving}
                />
              </div>
            </>
          ) : (
            <ProjectLBTechnicalFields
              idPrefix={id}
              value={value}
              validPath={validPath}
              pathOverrides={pathOverrides}
              onChange={(next) => {
                setDraft(editLB(draft, current, next));
                setError(null);
              }}
              disabled={saving}
            />
          )}
        </div>

        <div className="modal-actions">
          <button
            type="button"
            className="btn btn-outline"
            onClick={onClose}
            disabled={saving}
          >
            Hủy bỏ
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={blocked}
          >
            {saving ? "Đang lưu…" : "Lưu thay đổi"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
