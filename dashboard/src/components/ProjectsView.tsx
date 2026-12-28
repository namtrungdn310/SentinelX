import { Box, Server, Settings2 } from "lucide-react";
import type { Node, Project } from "../types";

interface Props {
  projects: Project[];
  nodes: Node[];
  onSelectProject: (projectId: string) => void;
  onOpenCreateModal: () => void;
  onEditProject?: (project: Project) => void;
}

export function ProjectsView({
  projects,
  nodes,
  onSelectProject,
  onOpenCreateModal,
  onEditProject,
}: Props) {
  const serverCounts = new Map<string, number>();
  for (const node of nodes) {
    serverCounts.set(node.project_id, (serverCounts.get(node.project_id) ?? 0) + 1);
  }

  return (
    <div className="projects-view">
      <div className="page-heading">
        <h1>Dự án hạ tầng</h1>
        <button
          type="button"
          className="btn btn-primary"
          style={{ marginLeft: "auto" }}
          onClick={onOpenCreateModal}
        >
          + Tạo dự án mới
        </button>
      </div>

      {projects.length === 0 ? (
        <div className="panel-empty">
          <p>Không tìm thấy dự án nào phù hợp.</p>
        </div>
      ) : (
        <div className="directory">
          {projects.map((project) => {
            const lbEnabled = Boolean(project.load_balancer?.enabled);
            return (
              <article key={project.id}>
                <button className="open-project" onClick={() => onSelectProject(project.id)}>
                  <Box size={21}/>
                  <span><strong>{project.name}</strong><small title={project.id}>{project.description || project.id}</small></span>
                  <span className="project-badges">
                    <span className="project-server-count" title="Tổng số máy chủ trong dự án">
                      <Server size={13} aria-hidden="true" />
                      {serverCounts.get(project.id) ?? 0} máy chủ
                    </span>
                    <span className={lbEnabled ? "project-lb-pill" : undefined}>
                      {lbEnabled ? project.load_balancer?.algorithm === "least_in_flight" ? "Least In-Flight" : "Round Robin" : "Chưa bật cân bằng tải"}
                    </span>
                  </span>
                  <time>{new Date(project.created_at).toLocaleDateString("vi-VN")}</time>
                </button>
                {onEditProject && <button type="button" className="tool framed" title="Chỉnh sửa dự án & Load Balancer"
                  aria-label={`Cấu hình dự án ${project.name}`} onClick={() => onEditProject(project)}>
                  <Settings2 size={17} aria-hidden="true"/>
                </button>}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
