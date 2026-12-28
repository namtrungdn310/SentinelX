import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronsUpDown, LogOut,
  ArrowLeftRight,
  ChevronRight,
  Box,
  LayoutDashboard,
  Settings2,
  ShieldAlert,
  Sliders,
  Flame,
  Terminal,
  X,
} from "lucide-react";
import { InfrastructureOverview } from "./components/InfrastructureOverview";
import {
  nodeLabel,
  nodeAddresses,
} from "./presentation";
import type { ResourceHealth } from "./overview";
import { Header } from "./components/Header";
import { activeBlocks, currentResources, resourceLabels, resourceStatuses } from "./overview";
import { recentActivity } from "./events";
import { LiveEventStream } from "./components/LiveEventStream";
import { AddNodeModal } from "./components/AddNodeModal";
import { IncidentsView } from "./components/IncidentsView";
import { DefenseView } from "./components/DefenseView";
import { PoliciesView } from "./components/PoliciesView";
import { SettingsView } from "./components/SettingsView";
import { SecurityToast } from "./components/SecurityToast";
import { NodeDetailModal } from "./components/NodeDetailModal";
import { ProjectsView } from "./components/ProjectsView";
import { AddProjectModal } from "./components/AddProjectModal";
import { ProjectLBConfigModal } from "./components/ProjectLBConfigModal";
import { LoadBalancerView } from "./components/LoadBalancerView";
import { AuthView } from "./components/AuthView";
import { authService, type User } from "./auth";
import { useInfrastructure } from "./useInfrastructure";
import { fetchProjectActivity } from "./api";
import type { Incident, Node, RealtimeMessage } from "./types";

const STORAGE_KEY_SELECTED_PROJECT = "sentinelx_selected_project_id";

const getSavedProjectId = (): string | null => {
  try {
    return localStorage.getItem(STORAGE_KEY_SELECTED_PROJECT);
  } catch {
    return null;
  }
};

function focusMachines() {
  const panel = document.getElementById("overview-machines");
  panel?.focus({ preventScroll: true });
  panel?.scrollIntoView({ block: "start" });
}

const views = ["projects", "overview", "load-balancer", "events", "incidents", "defense", "policies", "settings"];
const isLegacyOverview = () => ["#hosts", "#metrics"].includes(window.location.hash);
const currentView = () => {
  const hash = window.location.hash.slice(1);
  if (isLegacyOverview()) return "overview";
  if (views.includes(hash)) {
    return hash;
  }
  return getSavedProjectId() ? "overview" : "projects";
};

export function App() {
  const [drawer, setDrawer] = useState(false);
  const [inspection, setInspection] = useState<Incident | null>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!drawer) return;
    closeButton.current?.focus();
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDrawer(false);
    };
    const trigger = menuButton.current;
    const desktop = window.matchMedia("(min-width: 901px)");
    const closeOnDesktop = () => { if (desktop.matches) setDrawer(false); };
    desktop.addEventListener("change", closeOnDesktop);
    window.addEventListener("keydown", close);
    return () => {
      desktop.removeEventListener("change", closeOnDesktop);
      window.removeEventListener("keydown", close);
      trigger?.focus();
    };
  }, [drawer]);
  const {
    projects,
    nodes,
    histories,
    events,
    notableEvents,
    isRefreshing,
    connectionError,
    unavailable,
    chartRequest,
    isConnected,
    latencyMs,
    loadData,
    loadHistory,
    addNode,
    createProject,
    updateProject,
    updateNode,
    deleteNode,
    incidents,
    incidentRevision, policyRevision, settingsRevision, lbRevision,
    defenseActions,
    syncProjectIncidents,
    syncProjectDefenseActions,
    syncNodeSettings,
    securityToasts,
    pushSecurityToast,
    dismissSecurityToast,
  } = useInfrastructure();
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(
    () => getSavedProjectId(),
  );
  const selectedProject =
    projects.find((project) => project.id === selectedProjectId) ?? null;
  const effectiveSelectedProjectId = selectedProject ? selectedProjectId : null;
  const projectIncidents = useMemo(
    () =>
      incidents.filter(
        (item) =>
          !effectiveSelectedProjectId || item.project_id === effectiveSelectedProjectId,
      ),
    [incidents, effectiveSelectedProjectId],
  );
  const activeIncidentsCount = useMemo(
    () =>
      projectIncidents.filter(
        (item) => item.status === "DETECTED" || item.status === "MITIGATING",
      ).length,
    [projectIncidents],
  );
  const handleIncidentsSynced = useCallback(
    (items: typeof incidents) => {
      syncProjectIncidents(effectiveSelectedProjectId, items);
    },
    [syncProjectIncidents, effectiveSelectedProjectId],
  );
  const [overviewTime, setOverviewTime] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setOverviewTime(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, []);
  const activeBlocksCount = useMemo(() => {
    const projectNodeIds = new Set(nodes
      .filter(n => !effectiveSelectedProjectId || n.project_id === effectiveSelectedProjectId)
      .map(n => n.id));
    return new Set(activeBlocks(defenseActions, overviewTime)
      .filter(a => projectNodeIds.has(a.node_id)).map(a => a.target_ip)).size;
  }, [defenseActions, nodes, effectiveSelectedProjectId, overviewTime]);
  const handleDefenseActionsSynced = useCallback(
    (items: typeof defenseActions) => {
      const ids = nodes
        .filter((node) => !effectiveSelectedProjectId || node.project_id === effectiveSelectedProjectId)
        .map((node) => node.id);
      syncProjectDefenseActions(ids, items);
    },
    [nodes, effectiveSelectedProjectId, syncProjectDefenseActions],
  );
  const [isAddNodeOpen, setIsAddNodeOpen] = useState(false);
  const [isAddProjectOpen, setIsAddProjectOpen] = useState(false);
  const [editingModal, setEditingModal] = useState<{
    projectId: string;
    mode: "lb" | "project";
  } | null>(null);
  const [detailNodeId, setDetailNodeId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeView, setActiveView] = useState(currentView);
  const [statusFacet, setStatusFacet] = useState<"all" | ResourceHealth>("all");
  const [currentUser, setCurrentUser] = useState<User | null>(() => authService.getCurrentUser());
  const effectiveView = !effectiveSelectedProjectId
    ? "projects"
    : activeView === "projects"
      ? "overview"
      : activeView;
  const mainRef = useRef<HTMLElement>(null);
  const previousView = useRef(activeView);
  const pendingMachines = useRef(false);
  const [activityHistory, setActivityHistory] = useState<{
    projectId: string;
    items: RealtimeMessage[];
    failed: boolean;
  } | null>(null);
  const activityProject = currentUser && effectiveView === "overview"
    ? effectiveSelectedProjectId : null;

  useEffect(() => {
    if (!activityProject || isRefreshing) return;
    let active = true;
    fetchProjectActivity(activityProject).then(
      items => {
        if (active) setActivityHistory({ projectId: activityProject, items, failed: false });
      },
      () => {
        if (active) setActivityHistory(previous => ({
          projectId: activityProject, failed: true,
          items: previous?.projectId === activityProject ? previous.items : [],
        }));
      },
    );
    return () => { active = false; };
  }, [activityProject, isRefreshing]);

  useEffect(() => {
    try {
      if (selectedProjectId) {
        localStorage.setItem(STORAGE_KEY_SELECTED_PROJECT, selectedProjectId);
      } else {
        localStorage.removeItem(STORAGE_KEY_SELECTED_PROJECT);
      }
    } catch {
      // Ignore storage errors
    }
  }, [selectedProjectId]);

  useEffect(() => {
    const onHash = () => {
      if (isLegacyOverview()) {
        window.history.replaceState(window.history.state, "", "#overview");
      }
      if (currentView() !== "incidents") setInspection(null);
      setActiveView(currentView());
      window.scrollTo({ top: 0, left: 0, behavior: "instant" });
    };
    if (isLegacyOverview()) onHash();
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => {
    if (previousView.current !== effectiveView) {
      window.scrollTo({ top: 0, left: 0, behavior: "instant" });
      mainRef.current?.focus({ preventScroll: true });
      previousView.current = effectiveView;
    }
    if (pendingMachines.current && effectiveView === "overview") {
      pendingMachines.current = false;
      focusMachines();
    }
  }, [effectiveView]);

  useEffect(() => {
    const viewTitles: Record<string, string> = {
      projects: "Dự án hạ tầng",
      overview: "Tổng quan hạ tầng",
      "load-balancer": "Cân bằng tải",
      events: "Nhật ký sự kiện",
      incidents: "Sự cố",
      defense: "Tường lửa",
      policies: "Chính sách bảo vệ",
      settings: "Cài đặt giám sát",
    };
    const subtitle =
      viewTitles[effectiveView] || "Giám sát hạ tầng & bảo vệ tự động";
    document.title = `SentinelX — ${subtitle}`;
  }, [effectiveView]);
  const navigate = (view: string) => {
    window.location.hash = view;
    setActiveView(view);
    window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  };
  const resetHostFilters = () => {
    setSearchQuery("");
    setStatusFacet("all");
  };
  const showMachines = () => {
    if (effectiveView === "overview") {
      requestAnimationFrame(focusMachines);
      return;
    }
    pendingMachines.current = true;
    window.history.pushState(null, "", "#overview");
    setInspection(null);
    setActiveView("overview");
  };
  const showAllMachines = () => {
    resetHostFilters();
    showMachines();
  };
  const handleNodeCreated = (node: Node) => {
    resetHostFilters();
    addNode(node);
  };
  const projectNodes = nodes.filter(
    (node) => !effectiveSelectedProjectId || node.project_id === effectiveSelectedProjectId,
  );
  const displayedProjects = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return projects;
    return projects.filter(
      (p) =>
        p.name.toLowerCase().includes(query) ||
        p.id.toLowerCase().includes(query) ||
        (p.description && p.description.toLowerCase().includes(query)),
    );
  }, [projects, searchQuery]);
  const counts: Record<ResourceHealth, number> = {
    ok: 0,
    warn: 0,
    recovering: 0,
    crit: 0,
    unenrolled: 0,
    unknown: 0,
  };
  const liveNodes = projectNodes.map(node => currentResources(node, histories, overviewTime));
  const statuses = resourceStatuses(liveNodes, histories, overviewTime, projectIncidents, defenseActions);
  statuses.forEach(({ health }) => counts[health]++);
  const displayedNodes = liveNodes.filter((node) => {
    if (statusFacet !== "all" && statuses.get(node.id)?.health !== statusFacet) return false;
    const query = searchQuery.trim().toLowerCase();
    if (query.startsWith("host:"))
      return [node.hostname, nodeLabel(node)].some(name => name.toLowerCase().includes(query.slice(5).trim()));
    if (query.startsWith("ip:"))
      return [node.ip_address, ...nodeAddresses(node)].some(ip => ip.toLowerCase().includes(query.slice(3).trim()));
    return (
      !query ||
      [nodeLabel(node), node.hostname, node.ip_address, ...nodeAddresses(node), node.status].some((value) =>
        value.toLowerCase().includes(query),
      )
    );
  });
  const detailNode = liveNodes.find(node => node.id === detailNodeId) ?? null;
  const isLoading = isRefreshing && nodes.length === 0;
  const filtered = Boolean(
    searchQuery ||
    statusFacet !== "all",
  );
  const pageHeadings: Record<string, string> = {
    overview: "Tổng quan hạ tầng",
    "load-balancer": "Cân bằng tải",
    events: "Nhật ký sự kiện",
    incidents: "Sự cố",
    defense: "Tường lửa",
    policies: "Chính sách bảo vệ",
    settings: "Cài đặt giám sát",
  };
  const openDetail = (node: Node) => {
    setDetailNodeId(node.id);
  };
  const matchesEventScope = (event: (typeof events)[number]) => {
    if (event.event === "pong") return false;
    if (!effectiveSelectedProjectId) return true;
    if (event.data.node_id) {
      return projectNodes.some((node) => node.id === event.data.node_id);
    }
    if (typeof event.data.project_id === "string") {
      return event.data.project_id === effectiveSelectedProjectId;
    }
    return false;
  };
  const savedActivity = activityHistory?.projectId === activityProject ? activityHistory : null;
  const recentEvents = recentActivity(notableEvents, savedActivity?.items ?? []).filter(matchesEventScope);

  const statusFilter = (
    <div className="scope-filters">
      <select
        aria-label="Lọc trạng thái"
        value={statusFacet}
        onChange={(event) => setStatusFacet(event.target.value as typeof statusFacet)}
      >
        <option value="all">Tất cả trạng thái</option>
        {Object.entries(resourceLabels).map(([health, label]) => (
          <option key={health} value={health}>{health === "unknown" ? "Thiếu mẫu mới" : label} ({counts[health as ResourceHealth]})</option>
        ))}
      </select>
      {filtered && (
        <button className="clear-filters" onClick={resetHostFilters}>
          <X size={12} aria-hidden="true" /> <span>Xóa bộ lọc</span>
        </button>
      )}
    </div>
  );

  if (!currentUser) {
    return <AuthView onAuthenticated={(user) => setCurrentUser(user)} />;
  }

  return (
    <div className="app-container">
      <a
        className="skip-link"
        href="#main-content"
        onClick={(event) => {
          event.preventDefault();
          window.scrollTo({ top: 0, left: 0, behavior: "instant" });
          mainRef.current?.focus({ preventScroll: true });
        }}
      >
        Đi đến nội dung
      </a>
      {drawer && <button className="drawer-shade" aria-label="Đóng trình đơn" onClick={() => setDrawer(false)} />}
      <aside className={"app-sidebar" + (drawer ? " is-open" : "")} id="navigation"
        onClick={event => { if ((event.target as HTMLElement).closest("a,button")) setDrawer(false); }}>
        <button ref={closeButton} className="tool menu-close" aria-label="Đóng điều hướng" onClick={() => setDrawer(false)}><X size={18}/></button>
        <a
          className="brand"
          href={effectiveSelectedProjectId ? "#overview" : "#projects"}
          aria-label="SentinelX dự án"
        >
          <span className="brand-mark">
            <img
              src={`${import.meta.env.BASE_URL}sentinelx-mark-v2.svg`}
              alt=""
              width={36}
              height={36}
              decoding="async"
            />
          </span>
          <span>
            Sentinel<span className="brand-x">X</span>
          </span>
        </a>
        {selectedProject && <button className="workspace-picker" title="Đổi dự án"
          onClick={() => {
            setSelectedProjectId(null);
            setStatusFacet("all");
            setSearchQuery("");
            navigate("projects");
          }}>
          <span>{selectedProject.name}</span><ChevronsUpDown size={16}/>
        </button>}
        <div className="sidebar-scroll">
        {selectedProject ? (
          <>
            <span className="nav-label">HẠ TẦNG</span>
            <nav aria-label="Điều hướng chính">
              {[
                { id: "overview", label: "Tổng quan", Icon: LayoutDashboard },
                {
                  id: "load-balancer",
                  label: "Cân bằng tải",
                  Icon: ArrowLeftRight,
                  count: selectedProject.load_balancer?.enabled
                    ? projectNodes.filter((n) => n.lb_role === "lb_backend").length
                    : undefined,
                },
                { id: "events", label: "Nhật ký sự kiện", Icon: Terminal },

              ].map(({ id, label, Icon, count }) => (
                <a
                  key={id}
                  className={`nav-item ${effectiveView === id ? "active" : ""}`}
                  href={`#${id}`}
                  onClick={() => {
                    window.scrollTo({ top: 0, left: 0, behavior: "instant" });
                  }}
                  aria-current={effectiveView === id ? "page" : undefined}
                >
                  <Icon size={18} />
                  <span>{label}</span>
                  {count !== undefined && <small>{count}</small>}
                  {effectiveView === id && <span className="nav-active-dot" />}
                </a>
              ))}
            </nav>
            <span className="nav-label nav-label-section">BẢO VỆ</span>
            <nav aria-label="Điều hướng bảo mật và tường lửa">
              {[
                { id: "incidents", label: "Sự cố", Icon: ShieldAlert, count: activeIncidentsCount, tone: "crit" },
                { id: "defense", label: "Tường lửa", Icon: Flame, count: activeBlocksCount, tone: "danger" },
                { id: "policies", label: "Chính sách bảo vệ", Icon: Sliders },
              ].map(({ id, label, Icon, count, tone }) => (
                <a
                  key={id}
                  className={`nav-item ${effectiveView === id ? "active" : ""}`}
                  href={`#${id}`}
                  onClick={() => {
                    window.scrollTo({ top: 0, left: 0, behavior: "instant" });
                  }}
                  aria-current={effectiveView === id ? "page" : undefined}
                >
                  <Icon size={18} />
                  <span>{label}</span>
                  {count !== undefined && count > 0 && (
                    <span className={`sidebar-badge badge-${tone || "crit"}`}>{count}</span>
                  )}
                  {effectiveView === id && <span className="nav-active-dot" />}
                </a>
              ))}
            </nav>
          </>
        ) : (
          <>
            <span className="nav-label">CỔNG DỰ ÁN</span>
            <nav aria-label="Điều hướng cổng dự án">
              <a
                className="nav-item active"
                href="#projects"
                aria-current="page"
              >
                <Box size={18} />
                <span>Danh sách dự án</span>
                <small>{projects.length}</small>
              </a>
            </nav>
          </>
        )}
        </div>

        {selectedProject && <a className={"nav-item preferences-link" + (effectiveView === "settings" ? " active" : "")}
          href="#settings" aria-current={effectiveView === "settings" ? "page" : undefined}>
          <Settings2 size={18}/><span>Cài đặt</span>
        </a>}
        {currentUser && (
          <div className="sidebar-user-footer">
            <div className="sidebar-user-profile">
              <span className="sidebar-user-avatar">
                {currentUser.username.charAt(0).toUpperCase()}
              </span>
              <div className="sidebar-user-info">
                <span className="sidebar-user-name" title={currentUser.username}>
                  {currentUser.username}
                </span>
                <span className="sidebar-user-email" title={currentUser.email}>
                  {currentUser.email}
                </span>
              </div>
            </div>
            <button
              type="button"
              className="sidebar-logout-btn"
              title="Đăng xuất khỏi hệ thống"
              onClick={() => {
                authService.logout();
                setInspection(null);
                setCurrentUser(null);
                setSelectedProjectId(null);
              }}
            >
              <LogOut size={16}/><span className="sr-only">Đăng xuất</span>
            </button>
          </div>
        )}
      </aside>
      <div className="app-workspace" inert={drawer}>
        <Header
          hideSearch={["events", "incidents", "defense", "policies", "settings"].includes(effectiveView)}
          projectName={selectedProject?.name}
          page={effectiveView === "projects" || effectiveView === "overview" ? undefined : pageHeadings[effectiveView]}
          menuButton={menuButton}
          expanded={drawer}
          onMenu={() => setDrawer(true)}
          selectedProject={effectiveSelectedProjectId}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          onSearchSubmit={showMachines}
          isConnected={isConnected}
          latencyMs={latencyMs}
        />
        <main
          ref={mainRef}
          tabIndex={-1}
          className="main-viewport"
          id="main-content"
        >
          {connectionError && (
            <div className="connection-error" role="alert">
              <span>{connectionError}</span>
              <button
                className="text-button"
                onClick={loadData}
                disabled={isRefreshing}
              >
                Thử lại <ChevronRight size={14} />
              </button>
            </div>
          )}

          {effectiveView === "projects" ? (
            <ProjectsView
              projects={displayedProjects}
              nodes={nodes}
              onSelectProject={(projectId) => {
                setSelectedProjectId(projectId);
                setSearchQuery("");
                navigate("overview");
              }}
              onOpenCreateModal={() => setIsAddProjectOpen(true)}
              onEditProject={(proj) => setEditingModal({ projectId: proj.id, mode: "project" })}
            />
          ) : (
            <>
              {effectiveView !== "incidents" && effectiveView !== "defense" && <div className="page-heading">
                <h1>{pageHeadings[effectiveView]}</h1>
              </div>}

          {effectiveView === "overview" && (
            <InfrastructureOverview
                lbRevision={lbRevision}
                filters={statusFilter}
                onAddNode={() => setIsAddNodeOpen(true)}
                unavailable={unavailable}
                events={recentEvents}
                activityState={!savedActivity ? "loading" : savedActivity.failed ? "error" : "ready"}
                isConnected={isConnected}
                onEvents={() => navigate("events")}
                onInspectIncident={item => { setInspection(item); navigate("incidents"); }}
                key={JSON.stringify([selectedProjectId, selectedProject?.load_balancer?.enabled])}
                nodes={projectNodes}
                filtered={displayedNodes}
                statuses={statuses}
                histories={histories}
                incidents={projectIncidents}
                now={overviewTime}
                blockedIps={activeBlocksCount}
                actions={defenseActions}
                project={selectedProject}
                isLoading={isLoading}
                onOpenLoadBalancer={() => navigate("load-balancer")}
                onIncidents={() => navigate("incidents")}
                onDefense={() => navigate("defense")}
                onOpenDetail={openDetail}
                onViewHosts={showAllMachines}
            />
          )}
          {effectiveView === "load-balancer" && selectedProject && (
            <LoadBalancerView
              lbRevision={lbRevision}
              key={selectedProject.id}
              project={selectedProject}
              projectNodes={projectNodes}
              onOpenConfig={() =>
                setEditingModal({ projectId: selectedProject.id, mode: "lb" })
              }
              onGoToHosts={showAllMachines}
              onUpdateProjectLB={updateProject}
              onUpdateNode={updateNode}
              onNotify={pushSecurityToast}
            />
          )}
          {effectiveView === "events" && effectiveSelectedProjectId && (
            <LiveEventStream
              key={selectedProjectId}
              projectId={effectiveSelectedProjectId}
              events={events}
              nodes={projectNodes}
              onNode={openDetail}
              onIncident={item => { setInspection(item); navigate("incidents"); }}
              isConnected={isConnected}
            />
          )}
          {effectiveView === "incidents" && (
            <IncidentsView
              key={effectiveSelectedProjectId}
              initialIncident={inspection?.project_id === effectiveSelectedProjectId ? inspection : null}
              selectedProjectId={effectiveSelectedProjectId}
              nodes={projectNodes}
              incidentRevision={incidentRevision}
              onIncidentsSynced={handleIncidentsSynced}
              onNotify={pushSecurityToast}
            />
          )}
          {effectiveView === "defense" && (
            <DefenseView
              key={effectiveSelectedProjectId}
              policyRevision={policyRevision}
              selectedProjectId={effectiveSelectedProjectId}
              nodes={projectNodes}
              defenseRevision={incidentRevision}
              onIncident={item => { setInspection(item); navigate("incidents"); }}
              onActionsSynced={handleDefenseActionsSynced}
              onNotify={pushSecurityToast}
            />
          )}
          {effectiveView === "policies" && (
            <PoliciesView
              nodes={projectNodes}
              key={effectiveSelectedProjectId}
              policyRevision={policyRevision}
              selectedProjectId={effectiveSelectedProjectId}
              projects={projects}
              onNotify={pushSecurityToast}
            />
          )}
          {effectiveView === "settings" && (
            <SettingsView
              key={effectiveSelectedProjectId}
              settingsRevision={settingsRevision}
              selectedProjectId={effectiveSelectedProjectId}
              projects={projects}
              nodes={nodes}
              onSettingsPersisted={syncNodeSettings}
              onNotify={pushSecurityToast}
            />
          )}
            </>
          )}
        </main>
      </div>
      <AddNodeModal
        key={isAddNodeOpen ? (effectiveSelectedProjectId ?? "all") : "closed"}
        projects={projects}
        selectedProjectId={effectiveSelectedProjectId}
        isOpen={isAddNodeOpen}
        onClose={() => setIsAddNodeOpen(false)}
        nodes={nodes}
        onNodeCreated={handleNodeCreated}
      />
      <AddProjectModal
        key={isAddProjectOpen ? "add-proj-open" : "add-proj-closed"}
        isOpen={isAddProjectOpen}
        onClose={() => setIsAddProjectOpen(false)}
        onCreateProject={async (name, desc) => {
          const created = await createProject(name, desc);
          if (created) {
            setSelectedProjectId(created.id);
            navigate("overview");
          }
        }}
      />
      <ProjectLBConfigModal
        key={editingModal ? `${editingModal.mode}:${editingModal.projectId}` : "edit-closed"}
        isOpen={Boolean(editingModal)}
        project={projects.find((p) => p.id === editingModal?.projectId) ?? null}
        pathOverrides={projectNodes.filter((n) => n.lb_role === "lb_backend" && n.lb_health_path).length}
        mode={editingModal?.mode ?? "lb"}
        onClose={() => setEditingModal(null)}
        onSave={async (projectId, payload) => {
          await updateProject(projectId, payload);
        }}
      />
      {detailNode && (
        <NodeDetailModal
          key={detailNode.id}
          node={detailNode}
          resourceStatus={statuses.get(detailNode.id)}
          samples={histories[detailNode.id] ?? []}
          historyRequest={chartRequest?.nodeId === detailNode.id ? chartRequest : null}
          loadHistory={loadHistory}
          isOpen={Boolean(detailNode)}
          onClose={() => setDetailNodeId(null)}
          onUpdateNode={updateNode}
          onDeleteNode={async (idToDelete) => {
            await deleteNode(idToDelete);
            setDetailNodeId(null);
          }}
        />
      )}
      {selectedProject && (
        <SecurityToast
          toasts={securityToasts}
          onClose={dismissSecurityToast}
          onNavigate={navigate}
        />
      )}

    </div>
  );
}
export default App;
