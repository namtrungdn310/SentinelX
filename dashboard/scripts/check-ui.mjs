import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

// Render smoke checks run without a Controller, database, browser or extra packages.
// They verify route rendering, wire ID mapping, sample order and data truthfulness.
const root = fileURLToPath(new URL("../", import.meta.url));
const cacheDir = await mkdtemp(join(tmpdir(), "sentinelx-ui-check-"));
const server = await createServer({
    root,
    cacheDir,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false },
    appType: "custom",
});
globalThis.window = {
    location: { hash: "#overview", origin: "http://dashboard.test" },
};
let passed = 0;
const check = (name, test) => {
    test();
    passed++;
    console.log("PASS", name);
};
try {
    const [brandMark, favicon, entryHtml, themeCss, appCss] = await Promise.all([
        "public/sentinelx-mark-v2.svg",
        "public/sentinelx-favicon-v2.svg",
        "index.html",
        "src/index.css",
        "src/App.css",
    ].map((file) => readFile(join(root, file), "utf8")));
    check("Logo geometry and console brand colors are consistent", () => {
        const paths = (svg) => [...svg.matchAll(/\bd="([^"]+)"/g)].map((match) => match[1]);
        assert.equal(paths(brandMark).length, 2);
        assert.deepEqual(paths(favicon), paths(brandMark));
        for (const [token, color] of [["brand-ink", "#25282D"], ["brand-cyan", "#147D73"]]) {
            assert.ok(brandMark.includes(`fill="${color}"`));
            assert.ok(favicon.includes(`fill="${color}"`));
            assert.ok(themeCss.toLowerCase().includes(`--${token}: ${color.toLowerCase()}`));
        }
        assert.ok(!/linearGradient|filter=/.test(brandMark));
        assert.match(appCss, /\.brand-x\s*\{\s*color:\s*var\(--brand-cyan\)/);
        assert.match(favicon, /prefers-color-scheme:\s*dark/);
        assert.match(entryHtml, /href="%BASE_URL%sentinelx-favicon-v2\.svg"/);
        assert.ok(!entryHtml.includes("sentinelx-mark-v1"));
    });
    const { App } = await server.ssrLoadModule("/src/App.tsx");
    const { TelemetryChart } = await server.ssrLoadModule(
        "/src/components/TelemetryChart.tsx",
    );
    const { KPICards } = await server.ssrLoadModule(
        "/src/components/KPICards.tsx",
    );
    const { NodeDetailModal } = await server.ssrLoadModule("/src/components/NodeDetailModal.tsx");
    const { reaction, readyForFirewall, actionText, recoveryEvidence } = await server.ssrLoadModule("/src/protection.ts");
    const { isValidIpLiteral, nodeHealth, nodeHealthLabel, validateManualBlockIp, validateWhitelistCidr } = await server.ssrLoadModule("/src/presentation.ts");
    const { filterEvents, eventLabel, eventCategory, eventTone, journalKey, formatRealtimeMessage, mergeEvents } = await server.ssrLoadModule("/src/events.ts");
    const { LiveEventStream } = await server.ssrLoadModule("/src/components/LiveEventStream.tsx");
    const { IncidentsView } = await server.ssrLoadModule("/src/components/IncidentsView.tsx");
    const { Totals } = await server.ssrLoadModule("/src/components/Operations.tsx");
    const { IncidentDetailModal } = await server.ssrLoadModule("/src/components/IncidentDetailModal.tsx");
    const { DefenseView } = await server.ssrLoadModule("/src/components/DefenseView.tsx");
    const { ManualBlockModal } = await server.ssrLoadModule("/src/components/ManualBlockModal.tsx");
    const { PoliciesView } = await server.ssrLoadModule("/src/components/PoliciesView.tsx");
    const { EditPolicyModal } = await server.ssrLoadModule("/src/components/EditPolicyModal.tsx");
    const { AddWhitelistModal } = await server.ssrLoadModule("/src/components/AddWhitelistModal.tsx");
    const { SettingsView } = await server.ssrLoadModule("/src/components/SettingsView.tsx");
    const { LoadBalancerView } = await server.ssrLoadModule("/src/components/LoadBalancerView.tsx");
    const { LBPoolPickerModal } = await server.ssrLoadModule("/src/components/LBPoolPickerModal.tsx");
    const { AddProjectModal } = await server.ssrLoadModule("/src/components/AddProjectModal.tsx");
    const { editLB, lbFormState } = await server.ssrLoadModule("/src/lbDraft.ts");
    const { ProjectLBConfigModal } = await server.ssrLoadModule("/src/components/ProjectLBConfigModal.tsx");
    const { AddNodeModal } = await server.ssrLoadModule("/src/components/AddNodeModal.tsx");
    const { AgentInstallSection } = await server.ssrLoadModule("/src/components/AgentInstallSection.tsx");
    const { buildLinuxBundleCommand, buildDevUvCommand } = await server.ssrLoadModule("/src/agentInstall.ts");
    const { SecurityToast } = await server.ssrLoadModule("/src/components/SecurityToast.tsx");
    const { Header } = await server.ssrLoadModule("/src/components/Header.tsx");
    check("Header keeps connection feedback and theme control without a refresh button", () => {
        const html = renderToStaticMarkup(createElement(Header, {
            selectedProject: "demo", searchQuery: "", isConnected: true, latencyMs: 5,
        }));
        assert.match(html, /Đã kết nối Controller/);
        assert.match(html, /Giao diện tối/);
        assert.doesNotMatch(html, /Làm mới|refresh-cw/);
    });
    const { InfrastructureOverview } = await server.ssrLoadModule("/src/components/InfrastructureOverview.tsx");
    const { TELEMETRY_PRESETS } = await server.ssrLoadModule("/src/presets.ts");

    const TEST_PROJECTS = [
        {
            id: "proj-prod-01",
            name: "Production Web Cluster",
            description: "Main production ingress cluster",
            created_at: "2026-10-15T08:00:00Z",
            load_balancer: {
                enabled: true,
                algorithm: "round_robin",
                listen_port: 8080,
                lb_url: "http://192.168.1.5:8080",
                health_path: "/health",
                health_interval_seconds: 3,
                failure_threshold: 3,
                success_threshold: 2,
                backend_node_ids: ["node-api-01", "node-api-02"],
            },
        },
        {
            id: "proj-staging-01",
            name: "Staging Env",
            description: null,
            created_at: "2026-10-16T08:00:00Z",
            load_balancer: {
                enabled: false,
                algorithm: "round_robin",
                listen_port: 8080,
                lb_url: null,
                health_path: "/health",
                probe_interval_seconds: 10,
                failure_threshold: 3,
                recovery_threshold: 2,
                backend_node_ids: [],
            },
        },
        {
            id: "proj-db-01",
            name: "Database Cluster",
            description: "PostgreSQL cluster",
            created_at: "2026-10-17T08:00:00Z",
            load_balancer: {
                enabled: false,
                algorithm: "round_robin",
                listen_port: 8080,
                lb_url: null,
                health_path: "/health",
                probe_interval_seconds: 10,
                failure_threshold: 3,
                recovery_threshold: 2,
                backend_node_ids: [],
            },
        },
    ];
    const TEST_NODES = [
        {
            id: "node-api-01",
            project_id: "proj-prod-01",
            hostname: "api-gateway-node",
            ip_address: "10.0.1.15",
            os_info: "Ubuntu 24.04",
            status: "online",
            last_seen: "2026-11-24T10:00:00Z",
            created_at: "2026-10-15T08:05:00Z",
            lb_role: "lb_backend",
            agent_capabilities: {
                hardware: {
                    cpu_cores: 8,
                    total_memory_bytes: 16 * 1024 ** 3,
                    total_disk_bytes: 200 * 1024 ** 3,
                },
            },
            latestCpu: 42.5,
            latestMemory: 58.2,
            latestDisk: 35.0,
            latestRxBytes: 120000,
            latestTxBytes: 98000,
        },
        {
            id: "node-api-02",
            project_id: "proj-prod-01",
            hostname: "worker-celery-pool",
            ip_address: "10.0.1.25",
            os_info: "Ubuntu 24.04",
            status: "online",
            last_seen: "2026-11-24T10:00:00Z",
            created_at: "2026-10-15T08:10:00Z",
            lb_role: "lb_backend",
            latestCpu: 68.0,
            latestMemory: 74.0,
            latestDisk: 41.0,
            latestRxBytes: 85000,
            latestTxBytes: 64000,
        },
        {
            id: "node-db-01",
            project_id: "proj-db-01",
            hostname: "pg-primary-cluster",
            ip_address: "10.0.2.10",
            os_info: "Ubuntu 24.04",
            status: "online",
            last_seen: "2026-11-24T10:00:00Z",
            created_at: "2026-10-17T08:05:00Z",
            lb_role: "standalone",
            latestCpu: 31.0,
            latestMemory: 62.0,
            latestDisk: 55.0,
        },
        {
            id: "node-db-02",
            project_id: "proj-db-01",
            hostname: "backup-storage-nas",
            ip_address: "10.0.2.20",
            os_info: "Ubuntu 24.04",
            status: "offline",
            last_seen: "2026-11-24T09:00:00Z",
            created_at: "2026-10-17T08:10:00Z",
            lb_role: "standalone",
        },
    ];
    const TEST_POLICIES = [
        {
            id: "pol-syn-01",
            project_id: "proj-prod-01",
            name: "TCP Flood / SYN Flood",
            event_type: "syn_flood_detector",
            action_type: "BLOCK_IP_NFTABLES",
            target_params: { threshold: 200 },
            is_auto_execute: true,
            cooldown_seconds: 60,
            block_duration_seconds: 1800,
            is_active: true,
        },
        {
            id: "pol-scan-01",
            project_id: "proj-prod-01",
            name: "Chặn các IP quét cổng",
            event_type: "port_scan_detector",
            action_type: "BLOCK_IP_NFTABLES",
            target_params: { threshold: 15 },
            is_auto_execute: true,
            cooldown_seconds: 60,
            block_duration_seconds: 1800,
            is_active: true,
        },
        {
            id: "pol-udp-01",
            project_id: "proj-prod-01",
            name: "UDP Flood / Traffic Spike",
            event_type: "udp_flood_detector",
            action_type: "BLOCK_IP_NFTABLES",
            target_params: { threshold: 30 },
            is_auto_execute: true,
            cooldown_seconds: 60,
            block_duration_seconds: 1800,
            is_active: true,
        },
        {
            id: "pol-cpu-01",
            project_id: "proj-prod-01",
            name: "Quá tải CPU",
            event_type: "cpu_threshold_detector",
            action_type: "ALERT_ONLY",
            target_params: { threshold: 75 },
            is_auto_execute: false,
            cooldown_seconds: 60,
            block_duration_seconds: 1800,
            is_active: false,
        },
        {
            id: "pol-mem-01",
            project_id: "proj-prod-01",
            name: "Quá tải RAM",
            event_type: "memory_exhaustion_detector",
            action_type: "RESTART_SERVICE",
            target_params: { service_name: "nginx" },
            is_auto_execute: true,
            cooldown_seconds: 60,
            block_duration_seconds: 1800,
            is_active: true,
        },
        {
            id: "pol-disk-01",
            project_id: "proj-prod-01",
            name: "Đầy dung lượng ổ đĩa",
            event_type: "disk_full_detector",
            action_type: "ALERT_ONLY",
            target_params: { threshold: 85 },
            is_auto_execute: false,
            cooldown_seconds: 60,
            block_duration_seconds: 1800,
            is_active: false,
        },
    ];
    const TEST_INCIDENTS = [
        {
            id: "inc-syn-401",
            project_id: "proj-prod-01",
            node_id: "node-api-01",
            incident_type: "syn_flood_detector",
            status: "MITIGATING",
            severity: "CRITICAL",
            title: "Tấn công SYN Flood",
            summary: "IP: 203.0.113.195 · 750 pps (>= 200 pps)\nnftables: DROP 203.0.113.195 (thời hạn: 30 phút)",
            event_count: 3,
            opened_at: "2026-11-24T09:58:00Z",
            last_seen_at: "2026-11-24T09:59:00Z",
            resolved_at: null,
            defense_status: "EXECUTING",
            attacker_ip: "203.0.113.195",
        },
        {
            id: "inc-cpu-385",
            project_id: "proj-prod-01",
            node_id: "node-api-01",
            incident_type: "cpu_threshold_detector",
            status: "DETECTED",
            severity: "HIGH",
            title: "CPU vượt ngưỡng",
            summary: "CPU: 82.0% (>= 75.0%)",
            event_count: 1,
            opened_at: "2026-11-24T09:55:00Z",
            last_seen_at: "2026-11-24T09:55:00Z",
            resolved_at: null,
        },
        {
            id: "inc-disk-409",
            project_id: "proj-prod-01",
            node_id: "node-api-02",
            incident_type: "disk_full_detector",
            status: "DETECTED",
            severity: "HIGH",
            title: "Ổ đĩa gần đầy",
            summary: "Ổ đĩa /: 88.0% (>= 85.0%)",
            event_count: 1,
            opened_at: "2026-11-24T09:54:00Z",
            last_seen_at: "2026-11-24T09:54:00Z",
            resolved_at: null,
        },
        {
            id: "inc-mem-408",
            project_id: "proj-prod-01",
            node_id: "node-api-02",
            incident_type: "memory_exhaustion_detector",
            status: "DETECTED",
            severity: "HIGH",
            title: "RAM vượt ngưỡng",
            summary: "RAM: 87.5% (>= 85.0%)",
            event_count: 1,
            opened_at: "2026-11-24T09:53:00Z",
            last_seen_at: "2026-11-24T09:53:00Z",
            resolved_at: null,
            defense_status: "PENDING_EXECUTION",
        },
        {
            id: "inc-mem-405",
            project_id: "proj-prod-01",
            node_id: "node-api-01",
            incident_type: "memory_exhaustion_detector",
            status: "MITIGATING",
            severity: "CRITICAL",
            title: "Cạn kiệt RAM",
            summary: "RAM: 92.0% (>= 85.0%)\nservice: RESTART nginx",
            event_count: 2,
            opened_at: "2026-11-24T09:50:00Z",
            last_seen_at: "2026-11-24T09:52:00Z",
            resolved_at: null,
            defense_status: "EXECUTING",
        },
        {
            id: "inc-scan-402",
            project_id: "proj-prod-01",
            node_id: "node-api-01",
            incident_type: "port_scan_detector",
            status: "DETECTED",
            severity: "HIGH",
            title: "Quét cổng",
            summary: "IP: 198.51.100.42 · 48 cổng (TCP) (>= 15/10s)",
            event_count: 1,
            opened_at: "2026-11-24T09:48:00Z",
            last_seen_at: "2026-11-24T09:48:00Z",
            resolved_at: null,
            defense_status: "PENDING_EXECUTION",
            attacker_ip: "198.51.100.42",
        },
        {
            id: "inc-udp-395",
            project_id: "proj-prod-01",
            node_id: "node-api-02",
            incident_type: "udp_flood_detector",
            status: "MITIGATING",
            severity: "CRITICAL",
            title: "UDP Flood",
            summary: "IP: 198.51.100.77 · 180 pps (>= 30 pps)",
            event_count: 2,
            opened_at: "2026-11-24T09:45:00Z",
            last_seen_at: "2026-11-24T09:46:00Z",
            resolved_at: null,
            attacker_ip: "198.51.100.77",
        },
        {
            id: "inc-udp-398",
            project_id: "proj-prod-01",
            node_id: "node-api-02",
            incident_type: "udp_flood_detector",
            status: "DETECTED",
            severity: "CRITICAL",
            title: "UDP Flood bùng phát",
            summary: "IP: 198.51.100.77 · 5.420 pps (>= 30 pps) · 42.5 MB/s (>= 500.0 KB/s)",
            event_count: 1,
            opened_at: "2026-11-24T09:47:00Z",
            last_seen_at: "2026-11-24T09:47:00Z",
            resolved_at: null,
            attacker_ip: "198.51.100.77",
        },
        {
            id: "inc-syn-390",
            project_id: "proj-prod-01",
            node_id: "node-api-01",
            incident_type: "syn_flood_detector",
            status: "RESOLVED",
            severity: "CRITICAL",
            title: "SYN Flood đã xử lý",
            summary: "IP: 203.0.113.88 · đã chặn\nnftables: DROP 203.0.113.88 (thời hạn: 30 phút)",
            event_count: 3,
            opened_at: "2026-11-24T08:30:00Z",
            last_seen_at: "2026-11-24T08:32:00Z",
            resolved_at: "2026-11-24T09:00:00Z",
            defense_status: "EXECUTED",
            attacker_ip: "203.0.113.88",
        },
        {
            id: "inc-mem-389",
            project_id: "proj-prod-01",
            node_id: "node-api-02",
            incident_type: "memory_exhaustion_detector",
            status: "RESOLVED",
            severity: "CRITICAL",
            title: "RAM cao đã xử lý",
            summary: "RAM: 91.5% (>= 85.0%)\nservice: RESTART java",
            event_count: 2,
            opened_at: "2026-11-24T08:20:00Z",
            last_seen_at: "2026-11-24T08:21:00Z",
            resolved_at: "2026-11-24T08:25:00Z",
            defense_status: "EXECUTED",
        },
        {
            id: "inc-disk-391",
            project_id: "proj-prod-01",
            node_id: "node-api-01",
            incident_type: "disk_full_detector",
            status: "RESOLVED",
            severity: "HIGH",
            title: "Ổ đĩa đầy đã giải phóng",
            summary: "Ổ đĩa /tmp: 91.2% (>= 85.0%)",
            event_count: 1,
            opened_at: "2026-11-24T08:10:00Z",
            last_seen_at: "2026-11-24T08:10:00Z",
            resolved_at: "2026-11-24T08:15:00Z",
        },
        {
            id: "inc-cpu-382",
            project_id: "proj-prod-01",
            node_id: "node-api-02",
            incident_type: "cpu_threshold_detector",
            status: "RESOLVED",
            severity: "HIGH",
            title: "CPU quá tải đã hạ nhiệt",
            summary: "CPU: 88.0% (>= 75.0%)",
            event_count: 1,
            opened_at: "2026-11-24T08:00:00Z",
            last_seen_at: "2026-11-24T08:00:00Z",
            resolved_at: "2026-11-24T08:05:00Z",
        },
    ];
    const TEST_DEFENSE_ACTIONS = [
        {
            id: "act-01",
            node_id: "node-api-02",
            incident_id: "inc-syn-401",
            action_type: "BLOCK_IP_NFTABLES",
            target_ip: "203.0.113.195",
            command_payload: { duration_seconds: 1800, trigger_reason: "SYN Flood" },
            status: "APPLIED",
            triggered_by: "AUTO_POLICY",
            created_at: "2026-11-24T09:58:10Z",
            effective_until: "2099-01-01T00:00:00Z",
        },
        {
            id: "act-02",
            node_id: "node-api-01",
            incident_id: "inc-scan-402",
            action_type: "BLOCK_IP_NFTABLES",
            target_ip: "198.51.100.42",
            command_payload: { duration_seconds: 1800 },
            status: "PENDING",
            triggered_by: "AUTO_POLICY",
            created_at: "2026-11-24T09:48:10Z",
        },
        {
            id: "act-03",
            node_id: "node-api-02",
            incident_id: "inc-udp-395",
            action_type: "BLOCK_IP_NFTABLES",
            target_ip: "198.51.100.77",
            command_payload: { duration_seconds: 900 },
            status: "PENDING",
            triggered_by: "AUTO_POLICY",
            created_at: "2026-11-24T09:45:10Z",
        },
        {
            id: "act-04",
            node_id: "node-api-01",
            incident_id: "inc-mem-405",
            action_type: "RESTART_SERVICE",
            target_ip: null,
            command_payload: { service_name: "nginx" },
            status: "APPLIED",
            triggered_by: "AUTO_POLICY",
            created_at: "2026-11-24T09:50:10Z",
        },
    ];
    const TEST_WHITELIST = [
        {
            id: "wl-01",
            project_id: "proj-prod-01",
            cidr: "192.168.1.0/24",
            description: "LAN Subnet",
            created_at: "2026-10-15T08:00:00Z",
        },
    ];
    const node = TEST_NODES[0];
    const noop = () => {};

    assert.ok(Boolean(TELEMETRY_PRESETS.balanced));

    const authHtml = renderToStaticMarkup(createElement(App));
    check("App renders cleanly without mock data", () => {
        assert.ok(authHtml.includes("Sentinel"));
        assert.ok(!authHtml.includes("Dữ liệu mô phỏng"));
        assert.ok(!/NaN|undefined|Infinity/.test(authHtml));
    });

    check("Overview separates current host readings, open incidents and recent activity", () => {
        const overviewHtml = renderToStaticMarkup(
            createElement(InfrastructureOverview, {
                nodes: TEST_NODES,
                now: Date.now(),
                onOpenDetail: noop,
            }),
        );
        assert.ok(overviewHtml.includes('aria-label="Tổng quan toàn cụm"'));
        assert.ok(overviewHtml.includes('aria-label="Tài nguyên từng máy chủ"'));
        assert.ok(!overviewHtml.includes('aria-label="Diễn biến tài nguyên"'));
        assert.ok(overviewHtml.includes("Sự cố cần xử lý"));
        assert.ok(overviewHtml.includes("Hoạt động gần đây"));
        assert.match(overviewHtml, /<section class="sx-panel sx-machines"[^>]*>.*?<table class="sx-hosts"/);
        for (const id of ["overview-incidents", "overview-activity"]) {
            assert.ok(overviewHtml.includes(`<section class="sx-panel" aria-labelledby="${id}">`));
            assert.ok(overviewHtml.includes(`<h2 id="${id}">`));
        }
        assert.ok(!overviewHtml.includes("RX / TX"));
        assert.ok(overviewHtml.includes(">Nhận<") && overviewHtml.includes(">Gửi<"));
        assert.ok(!overviewHtml.includes('aria-label="Biểu đồ tài nguyên"'));
        assert.ok(!overviewHtml.includes('aria-label="Số mẫu dữ liệu"'));
        assert.ok(!overviewHtml.includes('id="host-fleet"'));
        assert.ok(!overviewHtml.includes('aria-label="Lọc sự kiện"'));
    });

    check("Telemetry is a single-host analysis view", () => {
        const metricsHtml = renderToStaticMarkup(
            createElement(TelemetryChart, {
                selectedNode: node,
                samples: [],
                isLoading: false,
            }),
        );
        assert.ok(metricsHtml.includes('aria-label="Biểu đồ tài nguyên"'));
    });
    const samples = [80, 20, 50].map((cpu, index) => ({
        observed_at: [
            "2026-10-16T10:02:00Z",
            "2026-10-16T10:00:00Z",
            "2026-10-16T10:01:00Z",
        ][index],
        cpu_percent: cpu,
        memory_percent: 60,
        disk_percent: null,
        network_rx_bytes: null,
        network_tx_bytes: null,
    }));
    const chart = renderToStaticMarkup(
        createElement(TelemetryChart, {
            selectedNode: node,
            samples,
            isLoading: false,
        }),
    );
    check("Chart sorts mixed REST / push samples chronologically", () => {
        assert.ok(chart.includes("<b>80.0%</b>"));
        const labels = [
            ...chart.matchAll(/class="chart-axis"[^>]*>([^<]+)</g),
        ].map((match) => match[1]);
        assert.ok(labels.length >= 7 && labels.length <= 10);
        assert.ok(chart.includes("Dùng phím mũi tên"));
    });
    check("Server details open on info and offer history only after enrollment", () => {
        const render = (status) => renderToStaticMarkup(createElement(NodeDetailModal, {
            node: { ...node, status }, isOpen: true, onClose: noop, samples, loadHistory: noop,
        }));
        for (const status of ["online", "offline"]) {
            const html = render(status);
            assert.match(html, /role="tab" aria-selected="true"[^>]*>Thông tin/);
            assert.match(html, /role="tab" aria-selected="false"[^>]*>Lịch sử tài nguyên/);
            assert.doesNotMatch(html, /class="telemetry-svg"/);
        }
        assert.doesNotMatch(render("unenrolled"), /role="tablist"|Lịch sử tài nguyên/);
    });
    check("Recorded measurements stay dated and disconnected across outages", () => {
        const observations = [0, 5, 3600, 3605].map(seconds => ({
            ...samples[0], observed_at: new Date(Date.UTC(2026, 11, 28, 1, 0, seconds)).toISOString(),
        }));
        const html = renderToStaticMarkup(createElement(TelemetryChart, {
            selectedNode: { ...node, status: "offline" }, samples: observations, isLoading: false,
        }));
        assert.ok(html.includes("Mẫu đã ghi"));
        assert.ok(html.includes(observations.at(-1).observed_at));
        assert.ok(html.includes("Khoảng trống"));
        assert.equal([...html.matchAll(/<path d="M[^"]+ L[^"]+ M[^"]+ L/g)].length, 2);
    });
    check("Unavailable telemetry has an explicit empty state", () => {
        const html = renderToStaticMarkup(
            createElement(TelemetryChart, {
                selectedNode: node,
                samples: [],
                isLoading: false,
            }),
        );
        assert.ok(html.includes("Chưa có mẫu dữ liệu"));
    });
    check("Failed telemetry offers retry", () => {
        const html = renderToStaticMarkup(
            createElement(TelemetryChart, {
                selectedNode: node,
                samples: [],
                isLoading: false,
                error: "Test error",
                onRetry: noop,
            }),
        );
        assert.ok(html.includes('role="alert"'));
        assert.ok(html.includes("Thử lại"));
    });
    check("Health reflects memory, thresholds and enrollment", () => {
        assert.equal(
            nodeHealth({ ...node, latestCpu: 10, latestMemory: 90 }),
            "warn",
        );
        assert.equal(
            nodeHealth({ ...node, status: "unenrolled", latestCpu: 95 }),
            "unenrolled",
        );
        assert.equal(nodeHealth({ ...node, status: "offline" }), "crit");
        assert.equal(nodeHealth({ ...node, status: "online", latestCpu: undefined }), "unknown");
        assert.equal(nodeHealth({ ...node, status: "online", latestCpu: 79.9, latestMemory: 84.9 }), "ok");
        assert.equal(nodeHealth({ ...node, status: "online", latestCpu: 80, latestMemory: 50 }), "warn");
        assert.equal(nodeHealth({ ...node, status: "online", latestCpu: 10, latestMemory: 85 }), "warn");
    });
    check("Status labels reflect real node status and thresholds without synthetic degradation", () => {
        assert.equal(nodeHealthLabel({ ...node, status: "online", latestCpu: 20, latestMemory: 30 }), "Ổn định");
        assert.equal(nodeHealthLabel({ ...node, status: "online", latestCpu: 80, latestMemory: 30 }), "Vượt ngưỡng");
        assert.equal(nodeHealthLabel({ ...node, status: "unenrolled", latestCpu: 99 }), "Chờ đăng ký");
        assert.equal(nodeHealthLabel({ ...node, status: "offline", latestCpu: 99 }), "Mất kết nối");
    });
    check("Overview KPI separates host connectivity from active security incidents", () => {
        const htmlNoIncidents = renderToStaticMarkup(createElement(KPICards, {
            nodes: [{ ...node, status: "unenrolled" }],
            incidents: [],
            isLoading: false,
        }));
        assert.ok(htmlNoIncidents.includes("Máy chủ trực tuyến"));
        assert.ok(htmlNoIncidents.includes("1 chờ đăng ký"));
        assert.ok(htmlNoIncidents.includes("Sự cố đang mở"));
        assert.ok(!htmlNoIncidents.includes("Cần xử lý"));
        assert.ok(!htmlNoIncidents.includes("stat-attention"));

        const activeProdIncidents = TEST_INCIDENTS.filter((i) => i.project_id === TEST_PROJECTS[0].id);
        const withIncidents = renderToStaticMarkup(createElement(KPICards, {
            nodes: [node],
            incidents: activeProdIncidents,
            isLoading: false,
        }));
        assert.ok(withIncidents.includes("stat-attention"));
        assert.ok(withIncidents.includes("khẩn cấp"));
        assert.ok(withIncidents.includes("cao"));
    });
    const detection = { event: "detection_alert", timestamp: "2026-11-06T10:00:00Z", data: {
        id: "detection-1", node_id: node.id, severity: "CRITICAL", detector_name: "cpu_threshold_detector",
        details: { metric_name: "cpu_percent", current_value: 98, threshold_value: 95, consecutive_samples: 3 },
    }};
    check("Resource warnings show values, severity, threshold and sample count", () => {
        const html = renderToStaticMarkup(createElement(LiveEventStream, { events: [detection], nodes: [node], isConnected: true }));
        assert.ok(html.includes("Khẩn cấp"));
        assert.ok(html.includes("CPU 98% ≥ 95%"));
        assert.ok(html.includes("3 mẫu liên tiếp"));
        assert.equal(eventCategory(detection), "resource");
        const high = { ...detection, data: { ...detection.data, severity: "HIGH", attacker_ip: "192.0.2.1" } };
        assert.deepEqual(filterEvents([high], [node], "security", "Cao"), [high]);
        assert.deepEqual(filterEvents([high, detection], [node], "security", "Mạng"), [high]);
        assert.deepEqual(filterEvents([detection], [node], "resource", "cpu_percent"), [detection]);
    });
    check("REST detection history merges with WebSocket replay by stable event ID", () => {
        const older = { ...detection, timestamp: "2026-11-06T09:00:00Z", data: { ...detection.data, id: "detection-2" } };
        const merged = mergeEvents([older, detection], [detection]);
        assert.deepEqual(merged, [detection, older]);
        assert.equal(mergeEvents(Array.from({ length: 100 }, (_, i) => ({ ...detection, data: { ...detection.data, id: String(i) } }))).length, 50);
    });
    const eventFixture = ["metric_update", "system_alert", "node_status", "heartbeat", "node_enrolled", "future_event"].map((event, i) => ({ event, timestamp: `2026-10-23T10:00:0${i}Z`, data: { node_id: node.id, message: "Thông tin thử nghiệm" } }));
    eventFixture[2].data = { node_id: node.id, previous_status: "offline", status: "online" };
    const useful = [eventFixture[1],eventFixture[2],eventFixture[4],eventFixture[5]];
    check("Journal keeps changes, not samples or heartbeat noise", () => {
        assert.deepEqual(filterEvents(eventFixture, [node], "all", ""), useful);
        assert.deepEqual(filterEvents(eventFixture, [node], "resource", ""), [eventFixture[1]]);
        assert.deepEqual(filterEvents(eventFixture, [node], "status", ""), [eventFixture[2],eventFixture[4]]);
        assert.equal(eventCategory({event:"admin_action",data:{}}), "admin");
        assert.equal(eventCategory({event:"defense_action_created",data:{}}), "defense");
        assert.equal(eventCategory({event:"detection_alert",data:{attacker_ip:"192.0.2.5"}}), "security");
        assert.equal(eventTone({event:"incident_update",data:{status:"RESOLVED",severity:"CRITICAL"}}), "ok");
        assert.equal(eventLabel("future_event"), "Sự kiện khác");
        assert.equal(eventLabel("toString"), "Sự kiện khác");
    });
    check("Search includes machine addresses, node names, alert text and categories", () => {
        assert.equal(filterEvents(eventFixture, [node], "all", " CẢNH BÁO ")[0], eventFixture[1]);
        assert.equal(filterEvents(eventFixture, [node], "admin", "system_alert").length, 0);
        assert.equal(filterEvents(eventFixture, [node], "all", node.hostname.toUpperCase()).length, useful.length);
        assert.equal(filterEvents(eventFixture, [{...node, ip_address:"192.0.2.11"}], "all", "192.0.2.11").length, useful.length);
        assert.equal(filterEvents(eventFixture, [node], "all", "thử nghiệm").length, 2);
        assert.equal(filterEvents(eventFixture, [node], "all", "future_event")[0], eventFixture[5]);
    });
    check("Journal shows scoped filters, dates, node and incident actions with no technical noise", () => {
        const admin={event:"admin_action",timestamp:"2026-10-24T10:05:00Z",data:{project_id:"p",id:"a", message:"Đã lưu cấu hình LB"}};
        const alert={...detection,data:{...detection.data,incident_id:"inc-1"}};
        const html = renderToStaticMarkup(createElement(LiveEventStream, {
            events: [...eventFixture,admin,alert,{...admin,data:{project_id:"other",message:"wrong project"}}],
            projectId:"p", nodes: [node], isConnected: true,
        }));
        assert.ok(html.includes('aria-pressed="true">Tất cả'));
        assert.ok(html.includes('aria-pressed="false">Mạng</button>'));
        assert.ok(!html.includes(">An ninh</button>"));
        for(const label of ["Tài nguyên","Kết nối","Bảo vệ","Quản trị","Trực tiếp",
            "Đã lưu cấu hình LB","23/10/2026","24/10/2026","journal-link host","journal-link incident"]) assert.ok(html.includes(label),label);
        assert.doesNotMatch(html,/Mẫu dữ liệu|wrong project|metric_update|future_event|heartbeat|journal-pause|Tạm dừng/);
        assert.match(html, /<thead>.*<\/thead><tbody class="journal-scroll"/);
        assert.equal((html.match(/<th scope="col">/g) ?? []).length, 4);
        const update = {event:"incident_update",timestamp:admin.timestamp,data:{id:"1",status:"MITIGATING"}};
        const resolved = {...update, data:{...update.data,status:"RESOLVED"}};
        assert.notEqual(journalKey(update),journalKey(resolved));
        assert.equal(mergeEvents([update,resolved],[resolved]).length,2);
        const persisted = {...alert,data:{...alert.data,record_id:"record"}};
        assert.deepEqual(mergeEvents([detection],[persisted]),[persisted]);
    });
    const overview = await server.ssrLoadModule("/src/overview.ts");
    check("Overview manages servers even when empty or filtered", () => {
        const render = nodes => renderToStaticMarkup(createElement(InfrastructureOverview, {
            nodes, filtered: [], now: Date.now(), onAddNode: noop,
        }));
        assert.match(render([]), /Thêm máy chủ.*Dự án chưa có máy chủ/);
        assert.match(render([node]), /Thêm máy chủ.*Thử đổi từ khóa/);
        const html = renderToStaticMarkup(createElement(InfrastructureOverview, {
            nodes: TEST_NODES, now: Date.now(), onAddNode: noop,
        }));
        assert.equal((html.match(/class="sx-host-sort"/g) ?? []).length, 4);
        assert.equal((html.match(/Thêm máy chủ/g) ?? []).length, 1);
        assert.match(html, /id="overview-machines".*Sắp xếp máy chủ.*Thêm máy chủ.*<table class="sx-hosts"/);
        assert.match(html, /Sắp xếp theo Tên máy tăng dần/);
        assert.doesNotMatch(html, /aria-sort=/);
    });
    check("Offline hosts keep their identity without resource values, capacities or bars", () => {
        const offline = { ...node, status: "offline", latestCpu: 0.68, latestMemory: 27.6, latestDisk: 18.4 };
        const table = renderToStaticMarkup(createElement(InfrastructureOverview, {
            nodes: [offline], now: Date.now(),
        }));
        const detail = renderToStaticMarkup(createElement(NodeDetailModal, {
            node: offline, isOpen: true, onClose: noop,
        }));
        for (const html of [table, detail]) {
            assert.ok(html.includes(offline.hostname) && html.includes(offline.ip_address));
            assert.ok(html.includes("Mất kết nối"));
            assert.doesNotMatch(html, /0\.68%|27\.6%|18\.4%|vCPU| GB|micro-meter|table-metric|tile-metrics|detail-resource-grid|Tạm ngừng cập nhật/);
        }
    });
    check("Sorting uses display names and live percentages with missing values last in both directions", () => {
        const now = Date.now();
        const live = { ...node, status: "online", latestCpu: 99, latestMemory: 99, latestDisk: 99 };
        const rows = overview.resourceRows([
            { ...live, id: "off", status: "offline", display_name: "Node 4" },
            { ...live, id: "old", display_name: "Node 3" },
            { ...live, id: "a", display_name: "Node 10", latestCpu: 0, latestMemory: 75, latestDisk: 20 },
            { ...live, id: "b", display_name: "Node 2", latestCpu: 10, latestMemory: 9, latestDisk: 40 },
        ], { old: [{ observed_at: new Date(now - 31000).toISOString() }] }, now);
        const order = sort => overview.sortResourceRows(rows, sort).map(row => row.node.id);
        const name = overview.nextHostSort(null, "name");
        assert.deepEqual(order(name), ["b", "old", "off", "a"]);
        assert.deepEqual(order(overview.nextHostSort(name, "name")), ["a", "off", "old", "b"]);
        for (const key of ["cpu", "memory", "disk"]) {
            const desc = overview.nextHostSort(name, key);
            const expected = key === "memory" ? ["a", "b"] : ["b", "a"];
            assert.deepEqual(order(desc), [...expected, "off", "old"]);
            assert.deepEqual(order(overview.nextHostSort(desc, key)), [...expected.reverse(), "off", "old"]);
        }
        assert.deepEqual(order(null), ["off", "old", "a", "b"]);
    });
    check("Reconnection waits for a newer observation and preserves the previous sample for history", () => {
        const now = Date.now();
        const last = { ...samples[0], observed_at: new Date(now - 5000).toISOString() };
        const history = { [node.id]: [last] };
        const offline = overview.trackOfflineSample(node, { ...node, status: "offline" }, history[node.id]);
        const reconnected = overview.trackOfflineSample(offline, { ...node, status: "online" }, history[node.id]);
        const waiting = overview.currentResources(reconnected, history, now);
        assert.equal(waiting.latestCpu, undefined);
        assert.equal(waiting.latestMemory, undefined);
        assert.equal(waiting.latestDisk, undefined);
        assert.equal(overview.resourceRows([reconnected], history, now)[0].cpu, null);
        assert.equal(history[node.id][0], last);
        const fresh = { [node.id]: [last, { ...last, observed_at: new Date(now).toISOString(), cpu_percent: 0 }] };
        const resumed = overview.currentResources({ ...reconnected, latestCpu: 0 }, fresh, now);
        assert.equal(resumed.latestCpu, 0);
        assert.equal(overview.currentResources(resumed, fresh, now + 31000).latestCpu, undefined);
        assert.match(renderToStaticMarkup(createElement(NodeDetailModal, {
            node: resumed, isOpen: true, onClose: noop,
        })), /detail-resource-grid.*0\.0%/);
    });
    check("Missing CPU / RAM is not displayed as 0% utilization", () => {
        const html = renderToStaticMarkup(createElement(InfrastructureOverview, {
            nodes: [{ ...node, status: "online", latestCpu: undefined, latestMemory: undefined }],
            now: Date.now(),
        }));
        assert.match(html, /data-label="CPU"[^>]*>—<\/td>/);
        assert.match(html, /data-label="RAM"[^>]*>—<\/td>/);
    });
    check("Rates use deltas and elapsed seconds, and exclude stale or offline nodes", () => {
        const now = Date.now();
        const sample = { ...samples[0], observed_at: new Date(now).toISOString(), network_rx_bytes: 250, network_tx_bytes: 0 };
        const pair = [{ ...sample, observed_at: new Date(now - 5000).toISOString() }, sample];
        const online = { ...node, status: "online", latestCpu: 0.35 };
        const rows = overview.resourceRows([online, { ...online, status: "offline" }], { [node.id]: pair }, now);
        assert.equal(rows[0].rx, 50);
        assert.equal(rows[1].rx, null);
        assert.equal(overview.formatRate(rows[0].tx), "0 B/s");
        assert.equal(overview.networkRate(pair, 0, "rx"), null);
        assert.equal(overview.networkRate([pair[0], { ...sample, network_rx_bytes: null }], 1, "rx"), null);
        assert.equal(overview.resourceRows([online], { [node.id]: pair }, now + 31000)[0].cpu, null);
        assert.equal(rows[1].cpu, null);
        const html = renderToStaticMarkup(createElement(InfrastructureOverview, { nodes: [online], histories: { [node.id]: pair }, now }));
        assert.ok(html.includes("0.028 / 8 vCPU") && html.includes("50.0 B/s") && html.includes("0 B/s"));
        assert.ok(!/NaN|Invalid Date|Infinity/.test(html));
    });
    check("Overview uses each machine's capacity and never substitutes percentages for missing totals", () => {
        const vm = { ...node, id: "vm", cpuCores: 2, totalMemoryBytes: 2 * 1024 ** 3,
            totalDiskBytes: 30 * 1024 ** 3, latestCpu: 0.3, latestMemory: 25, latestDisk: 20 };
        const html = renderToStaticMarkup(createElement(InfrastructureOverview, {
            nodes: [node, vm, { ...node, id: "unknown", agent_capabilities: {} }], now: Date.now(),
        }));
        assert.ok(html.includes("0.006 / 2 vCPU") && html.includes("3.4 / 8 vCPU"));
        assert.ok(html.includes("0.5 / 2.0 GB") && html.includes("9.3 / 16.0 GB"));
        assert.ok(html.includes("6.0 / 30.0 GB") && html.includes("70.0 / 200.0 GB"));
        assert.equal((html.match(/class="sx-usage">—<\/td>/g) ?? []).length, 3);
        assert.ok(html.includes("0.006 / 2 vCPU<small>(0.30%)</small>"));
        assert.ok(html.includes("0.5 / 2.0 GB<small>(25.0%)</small>"));
        assert.ok(html.includes("6.0 / 30.0 GB<small>(20.0%)</small>"));
        assert.ok(html.includes('data-label="Mẫu cuối">—</td>'));
    });
    check("Overview only shows per-host readings and retains the filter", () => {
        const html = renderToStaticMarkup(createElement(InfrastructureOverview, {
            nodes: TEST_NODES, now: Date.now(), filters: createElement("select", { "aria-label": "Lọc trạng thái" }),
        }));
        assert.doesNotMatch(html, /Tổng tài nguyên|Tổng tốc độ mạng|sx-capacity|sx-totals/);
        assert.match(html, /aria-label="Lọc trạng thái".*?<table class="sx-hosts"/);
    });
    check("Active blocks respect expiry", () => {
        const rule = { status: "APPLIED", target_ip: "192.0.2.1", action_type: "BLOCK_IP_NFTABLES",
          created_at: new Date(0).toISOString(), command_payload: { duration_seconds: 10 } };
        assert.equal(overview.activeBlocks([rule, { ...rule, status: "SIMULATED" }], 100).length, 1);
        assert.equal(overview.activeBlocks([rule], 10000).length, 0);
        assert.equal(overview.activeBlocks([{ ...rule, command_payload:{} }], 100).length, 0);
    });
    check("Overview counts distinct threats and uses live routability for LB", () => {
        const incident = { status: "DETECTED", severity: "HIGH", attacker_ip: "192.0.2.1" };
        const html = renderToStaticMarkup(createElement(KPICards, {
            nodes: [node], activeProject: TEST_PROJECTS[0], incidents: [incident, incident],
            status: { project_id: TEST_PROJECTS[0].id, enabled: true, sync_status: "synced",
                algorithm: "round_robin", reachable: true, total_backends: 3, routable_backends: 2 },
        }));
        assert.ok(html.includes("1 IP nghi vấn"));
        assert.match(html, /Cân bằng tải<.*?stat-value">2<span>\/ 3</);
        assert.ok(!html.includes("CPU trung bình"));
    });
    const api = await server.ssrLoadModule("/src/api.ts");
    const { mergeSamples, timeTicks } = await server.ssrLoadModule("/src/telemetry.ts");
    check("Live service memory survives REST refresh of the same timestamp only", () => {
        const service_memory = { unit: "example.service", current_bytes: 90, high_bytes: 100 };
        const merged = mergeSamples([{ ...samples[0], service_memory }], [
            { ...samples[0], service_memory: null }, samples[1],
        ]);
        assert.equal(merged[0].service_memory, undefined);
        assert.deepEqual(merged[1].service_memory, service_memory);
    });
    check("Service RAM, recovery and resolution use the same per-host state", () => {
        const now = Date.parse(samples[0].observed_at);
        const host = { ...node, status: "online", latestCpu: 0.5, latestMemory: 34.4, latestDisk: 19 };
        const issue = { id: "ram", node_id: host.id, title: "RAM dịch vụ", status: "MITIGATING" };
        const ack = { node_id: host.id, incident_id: issue.id, action_type: "CLEAR_APP_CACHE", status: "APPLIED" };
        const history = current_bytes => ({ [host.id]: [{ ...samples[0],
            service_memory: { unit: "example.service", current_bytes, high_bytes: 1000 } }] });
        const read = (value, incidents = [], actions = [], changes = {}, at = now) =>
            overview.resourceStatuses([{ ...host, ...changes }], history(value), at, incidents, actions).get(host.id);
        assert.equal(read(849).health, "ok");
        assert.equal(read(850).label, "RAM dịch vụ cao");
        assert.equal(read(944, [issue], [ack]).health, "warn");
        assert.equal(read(130, [issue], [ack]).health, "recovering");
        assert.equal(read(130, [issue], [ack]).label, "Đang theo dõi");
        assert.equal(read(130, [{ ...issue, status: "RESOLVED" }], [ack]).health, "ok");
        assert.equal(read(130, [{ ...issue, attacker_ip: "192.0.2.9" }], [ack]).health, "ok");
        assert.equal(read(130, [{ ...issue, node_id: "other" }], [ack]).health, "ok");
        assert.equal(read(130, [issue], [ack], { status: "offline" }).health, "crit");
        assert.equal(read(944, [issue], [ack], {}, now + 31000).health, "unknown");
        assert.equal(read(130, [issue], [ack], { latestCpu: 80 }).label, "CPU cao");
        assert.equal(read(130, [issue], [ack], { latestDisk: 85 }).health, "warn");
        for (const status of ["PENDING", "SENT", "FAILED", "SKIPPED"]) {
            assert.equal(read(130, [issue], [{ ...ack, status }]).health, "warn");
        }
        const html = renderToStaticMarkup(createElement(InfrastructureOverview, {
            nodes: [host], histories: history(944), now,
        }));
        assert.match(html, /sx-state warn.*94.4% hạn mức RAM.*RAM dịch vụ cao/);
        assert.ok(html.includes("34.4%"));
    });
    check("Overview keeps CPU alerts without charts, sparklines or a time picker", () => {
        const now = Date.parse(samples[0].observed_at);
        const hot = { ...node, id: "busy", hostname: "busy-host", status: "online", latestCpu: 80, latestMemory: 60 };
        const html = renderToStaticMarkup(createElement(InfrastructureOverview, {
            nodes: [{ ...hot, id: "idle", hostname: "idle-host", latestCpu: 0 }, hot],
            histories: { busy: [samples[0]] }, now, project: TEST_PROJECTS[0],
        }));
        assert.ok(html.includes('aria-label="Chi tiết busy-host"'));
        assert.ok(html.includes('class="sx-usage hot">6.4 / 8 vCPU'));
        assert.ok(!/cpu-cell|sparkline|0 0 1000 200|phút gần nhất/i.test(html));
        assert.ok(html.includes("CPU cao"));
        assert.ok(!html.includes("Máy chủ trên biểu đồ"));
        assert.ok(!html.includes("RAM dịch vụ"));
        assert.ok(!html.includes('role="slider"'));
        assert.ok(!html.includes("Yêu cầu/s"));
        assert.ok(!/NaN|Infinity/.test(html));
    });
    const { connectionChange, isNotableEvent, eventTitle, journalEvents, recentActivity, signalTime } = await server.ssrLoadModule("/src/events.ts");
    check("Controller timestamps order connectivity and telemetry cannot evict activity from the journal", () => {
        const clock = new Date(100000).toISOString();
        const loss = connectionChange({ ...node, status: "online" }, { ...node, status: "offline" }, clock);
        const replay = { event: "metric_update", timestamp: clock, data: {
            node_id: node.id, samples, received_at: new Date(70000).toISOString(),
        }};
        assert.ok(signalTime(replay) < signalTime(loss));
        assert.ok(Number.isNaN(signalTime({ ...loss, data: { status: "invalid" } })));
        const buffer = mergeEvents([loss], Array.from({ length: 55 }, (_, i) => ({
            ...replay, timestamp: new Date(101000 + i * 1000).toISOString(),
        })));
        assert.deepEqual(buffer, [loss]);
        assert.equal(journalEvents(buffer, [loss], [loss]).filter(isNotableEvent).length, 1);
        const queued = { event: "defense_action_created", timestamp: clock,
          data: { action_type: "BLOCK_IP_NFTABLES", duration_seconds: 30, target_ip: "192.0.2.1" } };
        assert.match(formatRealtimeMessage(queued), /30 giây/);
        assert.match(formatRealtimeMessage({ ...queued, event: "defense_action_updated",
          data: { ...queued.data, status: "EXPIRED" } }), /đã hết hạn/);
        const alert = { ...queued, data: { id: "alert", action_type: "ALERT_ONLY", status: "SKIPPED" } };
        const ack = { ...alert, event: "defense_action_updated" };
        assert.equal(formatRealtimeMessage(ack), "Ghi nhận cảnh báo theo chính sách");
        assert.equal(recentActivity([alert, ack]).length, 1);
    });
    check("Incidents and activity show elapsed hours and minutes until the day boundary", () => {
        const start = new Date("2026-12-27T02:00:00Z");
        const timestamp = start.toISOString();
        const renderAge = minutes => renderToStaticMarkup(createElement(InfrastructureOverview, {
            nodes: [node], now: start.getTime() + minutes * 60000, isConnected: true,
            incidents: [{ id: "test", status: "DETECTED", severity: "HIGH", started_at: timestamp, title: "CPU" }],
            events: [{ event: "incident_alert", timestamp, data: { id: "test", node_id: node.id, title: "CPU" } }],
        }));
        for (const [minutes, expected] of [
            [59, "59 phút trước"], [60, "1 giờ 00 phút trước"], [185, "3 giờ 05 phút trước"],
            [1439, "23 giờ 59 phút trước"], [1440, start.toLocaleDateString("vi-VN")],
        ]) {
            assert.equal(renderAge(minutes).split(">" + expected + "</time>").length - 1, 2, expected);
        }
    });
    check("Recent activity survives reload, deduplicates live replay and displays the newest five", () => {
        const saved = Array.from({ length: 6 }, (_, i) => ({
            event: "incident_alert", timestamp: new Date(100000 + i * 1000).toISOString(),
            data: { id: String(i), node_id: node.id, title: "case-" + i },
        }));
        const render = (events, activityState = "ready") => renderToStaticMarkup(createElement(InfrastructureOverview, {
            nodes: [node], events, activityState, isConnected: true, now: 200000,
        }));
        const restored = render(recentActivity(saved));
        assert.equal(restored, render(recentActivity([saved[5]], saved)));
        assert.equal((restored.match(/Phát hiện sự cố · case-/g) ?? []).length, 5);
        assert.ok(restored.indexOf("case-5") < restored.indexOf("case-1") && !restored.includes("case-0"));
        assert.match(render([], "error"), /Không tải được lịch sử hoạt động/);
        assert.doesNotMatch(render([], "loading"), /Dự án chưa có hoạt động/);
        assert.match(render([]), /Dự án chưa có hoạt động/);
    });
    check("Failed security queries do not produce reassuring zeroes or an empty incident message", () => {
        const html = renderToStaticMarkup(createElement(InfrastructureOverview, {
            nodes: [node], now: Date.now(), unavailable: { incidents: true, actions: true },
        }));
        assert.ok(html.includes("Chưa tải được danh sách sự cố"));
        assert.equal((html.match(/Chưa đồng bộ/g) ?? []).length, 2);
        assert.ok(!html.includes("Không có sự cố đang mở"));
    });
    check("Only actual connection transitions appear in activity, with searchable descriptions", () => {
        const up = { ...node, status: "online" };
        const down = { ...node, status: "offline" };
        const timestamp = samples[0].observed_at;
        assert.equal(connectionChange(up, { ...up, agent_capabilities: { bandwidth: 500 } }, timestamp), null);
        assert.equal(connectionChange(up, { ...down, id: "another" }, timestamp), null);
        const loss = connectionChange(up, down, timestamp);
        const recovery = connectionChange(down, up, timestamp);
        assert.ok(isNotableEvent(loss) && isNotableEvent(recovery));
        const earlier = { ...recovery, timestamp: new Date(Date.parse(timestamp) - 1000).toISOString() };
        assert.deepEqual(recentActivity([earlier], [recovery]), [recovery]);
        assert.match(formatRealtimeMessage(loss), /Mất kết nối/);
        assert.equal(filterEvents([loss, recovery], [node], "status", "kết nối lại")[0], recovery);
        assert.equal(eventTitle({ event: "detection_alert", data: { details: { attack_type: "PORT_SCAN" } } }), "Bất thường mạng");
        const noisy = ["metric_update","heartbeat","node_status"].map(event => ({event, timestamp, data: { status: "online" }}));
        const html = renderToStaticMarkup(createElement(InfrastructureOverview, {
            nodes: [up], events: [...noisy, recovery], now: Date.parse(timestamp), isConnected: true,
        }));
        assert.ok(html.includes("Đã kết nối lại"));
        assert.ok(!/node_status|Thay đổi trạng thái|Đã nhận sự kiện từ Controller|Máy chủ đang trực tuyến/.test(html));
    });
    check("Last sample uses local HH:mm:ss even when the node goes offline", () => {
        const observed = new Date(2026, 9, 16, 0, 2, 7);
        for (const status of ["online", "offline"]) {
            const html = renderToStaticMarkup(createElement(InfrastructureOverview, {
                nodes: [{ ...node, status }],
                histories: { [node.id]: [{ ...samples[0], observed_at: observed.toISOString() }] },
                now: observed.getTime() + (status === "offline" ? 7200000 : 1000),
            }));
            assert.match(html, /data-label="Mẫu cuối"><time [^>]*>00:02:07<\/time>/);
            if (status === "offline") assert.match(html, /Mất kết nối<\/span>.*class="sx-no-data"><\/td>/);
        }
    });
    check("Local midnight clears only yesterday's offline sample time and keeps the host visible", () => {
        const midnight = new Date(2027, 0, 1).getTime();
        const render = (now, time, status = "offline") => renderToStaticMarkup(createElement(InfrastructureOverview, {
            nodes: [{ ...node, status }], now,
            histories: { [node.id]: [{ ...samples[0], observed_at: new Date(time).toISOString() }] },
        }));
        const previous = midnight - 1000;
        assert.match(render(previous, previous), /23:59:59<\/time>/);
        const offline = render(midnight, previous);
        assert.ok(offline.includes(node.hostname));
        assert.match(offline, /Mất kết nối<\/span>.*data-label="Mẫu cuối"><\/td>/);
        assert.match(render(midnight, previous, "online"), /23:59:59<\/time>/);
        assert.match(render(midnight, midnight), /00:00:00<\/time>/);
        assert.match(render(midnight + 1000, midnight + 1000, "online"), /00:00:01<\/time>/);
    });
    check("Stale measurements are excluded and only unresolved incidents are listed, critical first", () => {
        const now = Date.parse(samples[0].observed_at) + 7200000;
        const incidents = ["HIGH", "CRITICAL", "MEDIUM"].map((severity, i) => ({
            id: String(i), severity, status: i === 2 ? "RESOLVED" : "DETECTED",
            title: "case-" + i, started_at: samples[0].observed_at,
        }));
        const html = renderToStaticMarkup(createElement(InfrastructureOverview, {
            nodes: [{ ...node, status: "online", latestCpu: 98 }], histories: { [node.id]: [samples[0]] }, now, incidents,
        }));
        assert.ok(html.includes("Mẫu đã cũ"));
        assert.match(html, /data-label="Mẫu cuối"><time [^>]*>\d{2}:\d{2}:\d{2}<\/time>/);
        assert.ok(!html.includes("sx-usage") && !html.includes("CPU cao"));
        assert.ok(html.includes("case-1") && html.indexOf("case-1") < html.indexOf("case-0"));
        assert.ok(!html.includes("case-2"));
    });
    const { ProjectsView } = await server.ssrLoadModule("/src/components/ProjectsView.tsx");
    check("Project selection and editing are independent keyboard controls", () => {
        const html = renderToStaticMarkup(createElement(ProjectsView, {
            projects: TEST_PROJECTS, nodes: TEST_NODES, onSelectProject: noop, onOpenCreateModal: noop, onEditProject: noop,
        }));
        assert.equal((html.match(/class="open-project"/g) ?? []).length, TEST_PROJECTS.length);
        assert.equal((html.match(/class="tool framed"/g) ?? []).length, TEST_PROJECTS.length);
        assert.equal((html.match(/lucide-settings-2/g) ?? []).length, TEST_PROJECTS.length);
        assert.ok(!html.includes("lucide-chevron-right"));
        assert.ok(html.includes("<h1>Dự án hạ tầng</h1>"));
        assert.ok(html.includes("Cấu hình dự án"));
        assert.ok(!html.includes('role="button"'));
    });
    check("Project totals precede the LB algorithm and include offline and standalone servers", () => {
        const html = renderToStaticMarkup(createElement(ProjectsView, {
            projects: TEST_PROJECTS, onSelectProject: noop, onOpenCreateModal: noop,
            nodes: [
                node,
                { ...node, id: "offline", status: "offline", lb_role: "standalone" },
                { ...node, id: "staging", project_id: TEST_PROJECTS[1].id },
            ],
        }));
        const rows = html.match(/<article>.*?<\/article>/g);
        assert.match(rows[0], /project-server-count.*2 máy chủ.*Round Robin/);
        assert.match(rows[1], /project-server-count.*1 máy chủ/);
        assert.match(rows[2], /project-server-count.*0 máy chủ/);
    });
    check("Late, duplicate and invalid samples never roll back the latest reading", () => {
        const merged = mergeSamples([samples[0]], [samples[1], samples[0], { ...samples[2], observed_at: "invalid" }]);
        assert.equal(merged.length, 2);
        assert.equal(merged.at(-1).cpu_percent, 80);
    });
    check("Clock ticks stay separated even when samples cluster at the end", () => {
        for (const width of [240, 322, 700, 1600]) {
            const ticks = timeTicks(0, 100000, width);
            for (let index = 1; index < ticks.length; index++) {
                assert.ok((ticks[index] - ticks[index - 1]) / 100000 * width >= 84);
            }
        }
        assert.deepEqual(timeTicks(100, 100, 322), [100]);
    });
    check("A single valid sample renders markers and invalid dates are excluded", () => {
        const html = renderToStaticMarkup(createElement(TelemetryChart, { selectedNode: node, samples: [samples[0], { ...samples[0], observed_at: "bad" }], isLoading: false }));
        assert.ok(html.includes("1 mẫu"));
        assert.ok(html.includes("<circle"));
        assert.ok(!/NaN|Invalid Date|Infinity/.test(html));
    });
    check("Unreadable disk is distinguishable from a measured zero in host details", () => {
        const render = (latestDisk) => renderToStaticMarkup(createElement(NodeDetailModal, {
            node: { ...node, latestDisk }, isOpen: true, onClose: noop,
        }));
        assert.ok(render(undefined).includes("Không có dữ liệu ổ đĩa"));
        assert.ok(!render(0).includes("Không có dữ liệu ổ đĩa"));
        assert.ok(render(0).includes("0.0%"));
    });
    check("Settings distinguishes effective sampling from the saved scope", () => {
        const html = renderToStaticMarkup(createElement(SettingsView, {
            selectedProjectId: TEST_PROJECTS[0].id,
            projects: TEST_PROJECTS,
            nodes: [5,2].map((telemetry,index)=>({...TEST_NODES[0],id:String(index),status:"online",project_id:TEST_PROJECTS[0].id,
                agent_capabilities:{settings:{active_profile:"balanced"},running_cadence:{telemetry,window:10,step:5}}})),
        }));
        for (const label of ["Toàn dự án","Một máy chủ","Đã đồng bộ","Chờ áp dụng"]) assert.ok(html.includes(label),label);
        assert.equal(html.split(">Lưu thay đổi</button>").length,2);
        assert.ok(!html.includes("settings-simple-toast"));
    });
    check("A cache recovery links to incidents rather than the firewall", () => {
        const html = renderToStaticMarkup(createElement(SecurityToast, {
            toasts: [{ id: "cache", type: "defense", title: "Đã dọn bộ nhớ đệm", targetView: "incidents" }],
            onClose: noop, onNavigate: noop,
        }));
        assert.match(html, /Xem chi tiết sự cố/);
        assert.doesNotMatch(html, /Xem bảng tường lửa/);
    });
    check("SecurityToast renders bottom stack for incidents, defense actions, and settings updates", () => {
        assert.equal(
            renderToStaticMarkup(createElement(SecurityToast, { toasts: [], onClose: noop, onNavigate: noop })),
            "",
        );
        const html = renderToStaticMarkup(createElement(SecurityToast, {
            toasts: [
                {
                    id: "inc-1",
                    type: "incident",
                    title: "Phát hiện sự cố an ninh mới",
                    message: "SYN Flood vượt ngưỡng cảnh báo (750 pps)",
                    attackerIp: "198.51.100.19",
                    severity: "CRITICAL",
                    targetView: "incidents",
                },
                {
                    id: "def-1",
                    type: "defense",
                    title: "Tường lửa đã kích hoạt",
                    message: "Đã khóa địa chỉ IP nguồn tấn công",
                    targetView: "defense",
                },
                {
                    id: "cfg-1",
                    type: "settings",
                    title: "Cập nhật cấu hình thành công",
                    message: "Đã áp dụng cấu hình [Tiết kiệm tài nguyên (Resource-Saving)] cho máy chủ api-gateway-node.",
                },
            ],
            onClose: noop,
            onNavigate: noop,
        }));
        assert.ok(html.includes("security-toast-stack"));
        assert.ok(html.includes("toast-incident"));
        assert.ok(html.includes("toast-defense"));
        assert.ok(html.includes("toast-settings"));
        assert.ok(html.includes('role="alert"'));
        assert.ok(html.includes('role="status"'));
        assert.ok(html.includes("Cập nhật cấu hình thành công"));
        assert.ok(html.includes("Đã áp dụng cấu hình [Tiết kiệm tài nguyên (Resource-Saving)] cho máy chủ api-gateway-node."));
        assert.equal((html.match(/toast-link-btn/g) || []).length, 2);
    });
    check("Operations totals highlight only positive counts with a known status", () => {
        const values = [["Đang mở", 4], ["Khẩn cấp đang mở", 2, "crit"], ["Đang xử lý", 1, "warn"],
            ["Đã giải quyết", 10, "ok"], ["Thất bại", 0, "crit"]];
        const cards = renderToStaticMarkup(createElement(Totals, { values, known: true }));
        assert.ok(cards.includes("<strong>4</strong>"));
        assert.ok(cards.includes('<strong data-tone="crit">2</strong>'));
        assert.ok(cards.includes('<strong data-tone="warn">1</strong>'));
        assert.ok(cards.includes('<strong data-tone="ok">10</strong>'));
        assert.ok(cards.includes("<strong>0</strong>"));
        const loading = renderToStaticMarkup(createElement(Totals, { values, known: false }));
        assert.equal(loading.match(/<strong>—<\/strong>/g)?.length, values.length);
    });
    check("History cleanup only offers resolved incidents and completed firewall commands", () => {
        const props = { selectedProjectId: TEST_PROJECTS[0].id, nodes: TEST_NODES };
        function hasTrigger(Component, extra) {
            const html = renderToStaticMarkup(createElement(Component, {...props, ...extra}));
            const trigger = html.match(/<button[^>]*cleanup-trigger[^>]*>/)?.[0];
            return trigger && !trigger.includes("disabled");
        }
        for (const status of ["DETECTED", "MITIGATING", "FALSE_POSITIVE", "RESOLVED"]) {
            const item = {...TEST_INCIDENTS[0], status, resolved_at: new Date().toISOString()};
            assert.equal(hasTrigger(IncidentsView, {initialIncidents:[item]}), status === "RESOLVED");
        }
        for (const [action_type, status, allowed] of [
            ["BLOCK_IP_NFTABLES","APPLIED",false], ["BLOCK_IP_NFTABLES","REVERTED",true],
            ["UNBLOCK_IP_NFTABLES","APPLIED",true], ["BLOCK_IP_NFTABLES","FAILED",true],
            ["BLOCK_IP_NFTABLES","PENDING",false], ["UNBLOCK_IP_NFTABLES","SENT",false],
            ["RESTART_WORKLOAD","FAILED",false],
        ]) {
            const item = {...TEST_DEFENSE_ACTIONS[0], action_type, status, effective_until:"2020-01-01T00:00:00Z"};
            assert.equal(hasTrigger(DefenseView, {initialActions:[item],initialHistory:true}), allowed);
            assert.equal(hasTrigger(DefenseView, {initialActions:[item]}), undefined);
        }
    });
    check("Incidents show recorded decisions and real commands independently of current policy", () => {
        const syn = TEST_INCIDENTS.find((i) => i.id === "inc-syn-401");
        const cpu = TEST_INCIDENTS.find((i) => i.id === "inc-cpu-385");
        const denied = {...syn,latest_decision:{status:"DENIED_WHITELIST"}};
        const html = renderToStaticMarkup(createElement(IncidentsView, {
            selectedProjectId: TEST_PROJECTS[0].id, nodes: TEST_NODES,
            initialIncidents: [denied,...TEST_INCIDENTS.filter(i=>i!==syn)],
        }));
        for (const label of ["Phản ứng hệ thống","Tài nguyên","Mạng","Đã giải quyết","Báo động giả",
            "Không chặn · IP được bảo vệ","Chưa có quyết định","Khẩn cấp đang mở"]) assert.ok(html.includes(label),label);
        assert.ok(!html.includes("inc-syn-401"));
        assert.ok(!html.includes("Chờ Agent nhận lệnh"));
        assert.equal(reaction(syn,[{incident_id:syn.id,action_type:"BLOCK_IP_NFTABLES",status:"SENT"}],Date.now()),"Chờ Agent xác nhận");
        assert.equal(reaction({...cpu,latest_decision:{status:"ACTION_AUTHORIZED",action_type:"ALERT_ONLY"}},[],Date.now()),"Chỉ cảnh báo");

        const modalHtml = renderToStaticMarkup(createElement(IncidentDetailModal, {
            incident: syn,
            nodes: TEST_NODES,
            policies: TEST_POLICIES,
            isOpen: true,
            onClose: noop,
        }));
        assert.ok(!modalHtml.includes("Cơ chế xử lý"));
        assert.ok(!modalHtml.includes("Kích hoạt lệnh chặn IP 203.0.113.195"));
        assert.ok(modalHtml.includes("Đang xử lý"));
        assert.ok(modalHtml.includes("\nnftables: DROP 203.0.113.195 (thời hạn: 30 phút)"));

        const mem = TEST_INCIDENTS.find((i) => i.id === "inc-mem-408");
        const memModalHtml = renderToStaticMarkup(createElement(IncidentDetailModal, {
            incident: mem,
            nodes: TEST_NODES,
            policies: TEST_POLICIES,
            isOpen: true,
            onClose: noop,
        }));
        assert.ok(memModalHtml.includes("Chưa có quyết định"));
        assert.ok(!memModalHtml.includes("Tự động · Tự động tối ưu"));

        const cpuModalHtml = renderToStaticMarkup(createElement(IncidentDetailModal, {
            incident: cpu,
            nodes: TEST_NODES,
            policies: TEST_POLICIES,
            isOpen: true,
            onClose: noop,
        }));
        assert.ok(cpuModalHtml.includes("Đã phát hiện"));
        assert.ok(!cpuModalHtml.includes("Chính sách tự động đang tắt"));

        const synResolved = TEST_INCIDENTS.find((i) => i.id === "inc-syn-390");
        const diskResolved = TEST_INCIDENTS.find((i) => i.id === "inc-disk-391");
        const synResolvedModal = renderToStaticMarkup(createElement(IncidentDetailModal, {
            incident: synResolved,
            nodes: TEST_NODES,
            policies: TEST_POLICIES,
            isOpen: true,
            onClose: noop,
        }));
        assert.ok(!synResolvedModal.includes("Xử lý tự động · Đã hoàn tất"));
        assert.ok(!synResolvedModal.includes("Xử lý thủ công · Đã đóng"));

        const diskResolvedModal = renderToStaticMarkup(createElement(IncidentDetailModal, {
            incident: diskResolved,
            nodes: TEST_NODES,
            policies: TEST_POLICIES,
            isOpen: true,
            onClose: noop,
        }));
        assert.ok(diskResolvedModal.includes("Ổ đĩa /tmp: 91.2% (&gt;= 85.0%)"));
        assert.ok(!diskResolvedModal.includes("Thủ công: Đã giải quyết"));

        const scan = TEST_INCIDENTS.find((i) => i.id === "inc-scan-402");
        assert.equal(scan.summary, "IP: 198.51.100.42 · 48 cổng (TCP) (>= 15/10s)");

        const udpMitigating = TEST_INCIDENTS.find((i) => i.id === "inc-udp-395");
        assert.ok(udpMitigating.summary.includes("180 pps (>= 30 pps)"));
        const udpDetected = TEST_INCIDENTS.find((i) => i.id === "inc-udp-398");
        assert.ok(udpDetected.summary.includes("5.420 pps (>= 30 pps) · 42.5 MB/s (>= 500.0 KB/s)"));

        const memResolved = TEST_INCIDENTS.find((i) => i.id === "inc-mem-389");
        const memMitigating = TEST_INCIDENTS.find((i) => i.id === "inc-mem-405");
        assert.equal(reaction(memMitigating,[],Date.now()), "Chưa có quyết định");
        assert.ok(memResolved.summary.includes("\nservice: RESTART java"));

        const memMitigatingModal = renderToStaticMarkup(createElement(IncidentDetailModal, {
            incident: memMitigating,
            nodes: TEST_NODES,
            policies: TEST_POLICIES,
            isOpen: true,
            onClose: noop,
        }));
        assert.ok(memMitigatingModal.includes("Đang xử lý"));
        assert.ok(!memMitigatingModal.includes("Kích hoạt khởi động lại dịch vụ nginx"));
        assert.ok(memMitigatingModal.includes("\nservice: RESTART nginx"));
        assert.ok(memMitigatingModal.includes("Đánh dấu đã giải quyết"));
        assert.ok(!synResolvedModal.includes("Đánh dấu đã giải quyết"));

        const scanModalHtml = renderToStaticMarkup(createElement(IncidentDetailModal, {
            incident: scan,
            nodes: TEST_NODES,
            policies: TEST_POLICIES,
            isOpen: true,
            onClose: noop,
        }));
        assert.ok(scanModalHtml.includes("Chưa có quyết định"));
        assert.ok(scanModalHtml.includes("Đánh dấu đã giải quyết"));

        const falsePositiveModal = renderToStaticMarkup(createElement(IncidentDetailModal, {
            incident: { ...scan, status: "FALSE_POSITIVE" },
            nodes: TEST_NODES,
            policies: TEST_POLICIES,
            isOpen: true,
            onClose: noop,
        }));
        assert.ok(falsePositiveModal.includes("Báo động giả"));
        assert.ok(!falsePositiveModal.includes("Đánh dấu đã giải quyết"));

        const deliveryFailedModal = renderToStaticMarkup(createElement(IncidentDetailModal, {
            incident: { ...scan, defense_status: "DELIVERY_FAILED" },
            nodes: TEST_NODES,
            policies: TEST_POLICIES,
            isOpen: true,
            onClose: noop,
        }));
        assert.ok(deliveryFailedModal.includes("Lỗi gửi lệnh"));
        assert.ok(deliveryFailedModal.includes("Đánh dấu đã giải quyết"));

        const executionFailedModal = renderToStaticMarkup(createElement(IncidentDetailModal, {
            incident: { ...scan, defense_status: "EXECUTION_FAILED" },
            nodes: TEST_NODES,
            policies: TEST_POLICIES,
            isOpen: true,
            onClose: noop,
        }));
        assert.ok(executionFailedModal.includes("Thực thi thất bại"));
        assert.ok(executionFailedModal.includes("Đánh dấu đã giải quyết"));

        const resolvedMsg = formatRealtimeMessage({
            event: "incident_update",
            timestamp: "2026-11-23T10:00:00Z",
            data: { id: "inc-1", title: "Tấn công SYN Flood", status: "RESOLVED" },
        });
        assert.ok(resolvedMsg.includes("Đã giải quyết"));
        assert.ok(!resolvedMsg.includes("RESOLVED"));

        const execErrMsg = formatRealtimeMessage({
            event: "incident_update",
            timestamp: "2026-11-23T10:00:00Z",
            data: {
                id: "inc-2",
                title: "Cạn kiệt RAM",
                status: "DETECTED",
                defense_status: "EXECUTION_FAILED",
            },
        });
        assert.ok(execErrMsg.includes("Kích hoạt bị lỗi"));
    });
    check("DefenseView scopes strictly to firewall actions and separates pending/reverted/failed controls", () => {
        const defaultProjectNodes = TEST_NODES.filter(
            (n) => n.project_id === TEST_PROJECTS[0].id,
        );
        const defenseHtml = renderToStaticMarkup(createElement(DefenseView, {
            selectedProjectId: TEST_PROJECTS[0].id,
            nodes: defaultProjectNodes,
            initialActions: TEST_DEFENSE_ACTIONS, initialHistory: true,
        }));
        for (const label of ["203.0.113.195","198.51.100.42","198.51.100.77","Chờ Agent nhận lệnh","Hủy lệnh","Lịch sử thực thi","Thời hạn"]) assert.ok(defenseHtml.includes(label),label);
        assert.ok(!defenseHtml.includes("RESTART_SERVICE"));
        assert.ok(!defenseHtml.includes("Vĩnh viễn"));
        const caps={executor_mode:"nftables",runtime_status:{executor:"ready"},supported_actions:["BLOCK_IP_NFTABLES","UNBLOCK_IP_NFTABLES"]};
        assert.ok(readyForFirewall({status:"online",agent_capabilities:caps}));
        assert.ok(!readyForFirewall({status:"offline",agent_capabilities:caps}));
        assert.ok(!readyForFirewall({status:"online",agent_capabilities:{...caps,executor_mode:"simulate"}}));
        assert.equal(actionText({status:"APPLIED",action_type:"BLOCK_IP_NFTABLES",effective_until:"2026-01-01T00:00:00Z"},Date.parse("2026-01-02T00:00:00Z")),"Hết hạn · chờ xác nhận gỡ");

        const modalHtml = renderToStaticMarkup(createElement(ManualBlockModal, {
            isOpen: true,
            onClose: noop,
            nodes: defaultProjectNodes,
            onActionCreated: noop,
        }));
        assert.ok(!modalHtml.includes('value="0"'));
        assert.ok(modalHtml.includes('value="1440"'));
        assert.ok(modalHtml.includes("Thời gian chặn IP"));

        const targetNode = defaultProjectNodes.find((n) => n.id === "node-api-02") ?? defaultProjectNodes[0];
        const prodWhitelist = TEST_WHITELIST.filter((w) => w.project_id === TEST_PROJECTS[0].id);
        assert.equal(validateManualBlockIp("203.0.113.250", targetNode, prodWhitelist, TEST_DEFENSE_ACTIONS).valid, true);
        assert.equal(validateManualBlockIp("2001:db8::99", targetNode, prodWhitelist, TEST_DEFENSE_ACTIONS).valid, true);
        assert.equal(validateManualBlockIp("not-an-ip", targetNode, prodWhitelist, TEST_DEFENSE_ACTIONS).valid, false);
        assert.equal(validateManualBlockIp("127.0.0.1", targetNode, prodWhitelist, TEST_DEFENSE_ACTIONS).valid, false);
        assert.equal(validateManualBlockIp("::1", targetNode, prodWhitelist, TEST_DEFENSE_ACTIONS).valid, false);
        assert.equal(validateManualBlockIp(targetNode.ip_address, targetNode, prodWhitelist, TEST_DEFENSE_ACTIONS).valid, false);
        assert.equal(validateManualBlockIp("192.168.1.55", targetNode, prodWhitelist, TEST_DEFENSE_ACTIONS).valid, false);
        assert.equal(validateManualBlockIp("203.0.113.195", targetNode, prodWhitelist, TEST_DEFENSE_ACTIONS).valid, false);
    });
    const { systemAddresses, localAddresses } = await server.ssrLoadModule("/src/protectedAddresses.ts");
    check("Protected IP roles come from configured rules, node IPs stay scoped per host", () => {
        const rules = systemAddresses({
            infrastructure:["127.0.0.0/8","192.0.2.5/32","192.168.10.1/32"],
            controller:["192.0.2.3/32"],lb:["192.0.2.4/32"],
        },new Map([["192.0.2.5/32","VMware VMnet8"],["192.0.2.6/32","unused"]]));
        assert.equal(rules.length,5);
        assert.match(rules[0].role,/Kết nối trong cùng một máy.*localhost/);
        assert.equal(rules[1].role,"VMware VMnet8");
        assert.doesNotMatch(rules[2].role,/VMware|Tailscale/);
        assert.match(rules[3].role,/Controller/);
        assert.equal(systemAddresses({controller:["192.0.2.3/32"]},new Map([
            ["192.0.2.3/32","Controller trong Docker"],
        ]))[0].role,"Controller trong Docker");
        assert.match(rules[4].role,/cân bằng tải/);
        const local = localAddresses(["first","second"].map(id=>({
            id, hostname:id, ip_address:"192.0.2.8", agent_capabilities:{addresses:["192.0.2.8","2001:db8::3"]},
        })));
        assert.equal(local.length,2);
        assert.deepEqual(local[0].addresses,["192.0.2.8","2001:db8::3"]);
        assert.notEqual(local[0].scope,rules[0].scope);
    });
    check("PoliciesView renders whitelist validation and fixed toggle-only system policies", async () => {
        const policiesHtml = renderToStaticMarkup(createElement(PoliciesView, {
            initialTab:"whitelist",
            nodes: TEST_NODES,
            selectedProjectId: TEST_PROJECTS[0].id,
            projects: TEST_PROJECTS,
            initialPolicies: TEST_POLICIES,
            initialWhitelist: TEST_WHITELIST,
        }));
        assert.ok(policiesHtml.includes("192.168.1.0/24"));
        assert.ok(policiesHtml.includes("Địa chỉ dùng cho"));
        assert.ok(policiesHtml.includes("Được bảo vệ trên"));
        assert.ok(policiesHtml.includes("Chỉ trên máy này"));
        assert.ok(policiesHtml.includes("Danh sách an toàn"));
        assert.ok(policiesHtml.includes("Chính sách tự động"));

        const fixedPoliciesTabHtml = renderToStaticMarkup(createElement(PoliciesView, {
            selectedProjectId: TEST_PROJECTS[0].id,
            projects: TEST_PROJECTS,
            initialTab: "policies",
            initialPolicies: TEST_POLICIES,
            initialWhitelist: TEST_WHITELIST,
        }));
        assert.ok(fixedPoliciesTabHtml.includes("TCP Flood / SYN Flood"));
        assert.ok(fixedPoliciesTabHtml.includes("Chặn các IP quét cổng"));
        assert.ok(fixedPoliciesTabHtml.includes("UDP Flood / Traffic Spike"));
        assert.ok(fixedPoliciesTabHtml.includes("Quá tải CPU"));
        assert.ok(fixedPoliciesTabHtml.includes("Quá tải RAM"));
        assert.ok(fixedPoliciesTabHtml.includes('role="switch"'));
        assert.ok(!fixedPoliciesTabHtml.includes("Làm mới chính sách"));
        assert.ok(!fixedPoliciesTabHtml.includes("Quy tắc tự động ứng phó"));
        assert.ok(!fixedPoliciesTabHtml.includes("Thêm chính sách"));
        assert.ok(fixedPoliciesTabHtml.includes("Chỉnh sửa chính sách"));
        assert.ok(!fixedPoliciesTabHtml.includes("nftables-badge"));
        assert.ok(!fixedPoliciesTabHtml.includes("adaptive-badge"));
        assert.ok(!fixedPoliciesTabHtml.includes("Xóa chính sách"));
        assert.ok(!fixedPoliciesTabHtml.includes("Vĩnh viễn"));

        const editNetHtml = renderToStaticMarkup(createElement(EditPolicyModal, {
            isOpen: true,
            onClose: noop,
            policy: TEST_POLICIES[0],
            onPolicyUpdated: noop,
        }));
        assert.ok(!editNetHtml.includes('value="0"'));
        assert.ok(editNetHtml.includes('value="86400"'));
        assert.ok(editNetHtml.includes("Thời gian chặn IP"));

        const cpuPol = TEST_POLICIES.find((p) => p.event_type === "cpu_threshold_detector");
        const editCpuHtml = renderToStaticMarkup(createElement(EditPolicyModal, {
            isOpen: true,
            onClose: noop,
            policy: cpuPol,
            onPolicyUpdated: noop,
        }));
        const verified = { verified: true, executor: "service_recovery", previous_pid: 42 };
        const restart = { action_type: "RESTART_WORKLOAD", status: "APPLIED",
          execution_metadata: { ...verified, action: "RESTART_WORKLOAD", pid: 100 } };
        assert.match(recoveryEvidence(restart), /PID 42 → 100/);
        assert.equal(recoveryEvidence({ ...restart, status: "FAILED" }), "");
        assert.match(recoveryEvidence({ action_type: "CLEAR_APP_CACHE", status: "APPLIED",
          execution_metadata: { ...verified, action: "CLEAR_APP_CACHE", pid: 42,
            before_bytes: 209715200, after_bytes: 31457280 } }), /200 → 30 MiB · Giữ nguyên PID 42/);
        const memPol = TEST_POLICIES.find((p) => p.event_type === "memory_exhaustion_detector");
        const editMemHtml = renderToStaticMarkup(createElement(EditPolicyModal, {
            isOpen: true,
            onClose: noop,
            policy: memPol,
            onPolicyUpdated: noop,
        }));
        for (const html of [editNetHtml, editCpuHtml, editMemHtml]) {
            assert.doesNotMatch(html, /-action"|Hành động|ALERT_ONLY|RESTART_WORKLOAD|CLEAR_APP_CACHE/);
            assert.match(html, /Thời gian nghỉ/);
        }
        assert.doesNotMatch(editMemHtml + editCpuHtml, /Thời gian chặn IP/);
        const { automaticEnabled, toggleAutomatic } = await server.ssrLoadModule("/src/policyRules.ts");
        for (const [base, action] of [[cpuPol,"RESTART_WORKLOAD"], [memPol,"CLEAR_APP_CACHE"],
            [TEST_POLICIES[0],"BLOCK_IP_NFTABLES"]]) {
            const preset = { ...base, action_type: "ALERT_ONLY", target_params: {},
                is_active: true, is_auto_execute: true, block_duration_seconds: 0 };
            assert.equal(automaticEnabled(preset), false);
            const on = { ...preset, ...toggleAutomatic(preset) };
            assert.equal(automaticEnabled(on), true);
            assert.equal(on.action_type, action);
            assert.equal(on.block_duration_seconds, action === "BLOCK_IP_NFTABLES" ? 300 : 0);
            const off = { ...on, ...toggleAutomatic(on) };
            assert.equal(automaticEnabled(off), false);
            assert.deepEqual({ ...off, ...toggleAutomatic(off) }, on);
            const render = policy => renderToStaticMarkup(createElement(PoliciesView, {
                selectedProjectId: TEST_PROJECTS[0].id, projects: TEST_PROJECTS, initialPolicies: [policy],
            }));
            assert.match(render(off), /Chỉ cảnh báo/);
            assert.match(render(off), /aria-checked="false"/);
            assert.match(render(on), /aria-checked="true"/);
            assert.doesNotMatch(render(on), /dịch vụ demo/i);
            if (action === "RESTART_WORKLOAD") {
                assert.match(render(on), />Khởi động lại dịch vụ</);
                assert.equal(actionText({ action_type: action, status: "APPLIED" }, Date.now()),
                    "Đã khởi động lại dịch vụ");
            }
            assert.doesNotMatch(render(on), /Chỉ cảnh báo/);
        }
        assert.throws(() => toggleAutomatic({ ...cpuPol, event_type:"disk_saturation_detector" }));
        assert.doesNotMatch(fixedPoliciesTabHtml, /Tự động xử lý Đầy dung lượng ổ đĩa/);

        const whitelistHtml = renderToStaticMarkup(createElement(AddWhitelistModal, {
            isOpen: true,
            onClose: noop,
            projectId: TEST_PROJECTS[0].id,
            onWhitelistCreated: noop,
        }));
        assert.ok(whitelistHtml.includes("Thêm IP an toàn"));

        const prodWhitelist = TEST_WHITELIST.filter((w) => w.project_id === TEST_PROJECTS[0].id);
        assert.equal(validateWhitelistCidr("203.0.113.10", prodWhitelist).valid, true);
        assert.equal(validateWhitelistCidr("2001:db8::/48", prodWhitelist).valid, true);
        assert.equal(validateWhitelistCidr("999.1.2.3", prodWhitelist).valid, false);
        assert.equal(validateWhitelistCidr("bad:ip", prodWhitelist).valid, false);
        assert.equal(validateWhitelistCidr("192.168.1.0/24", prodWhitelist).valid, false);
    });
    const originalFetch = globalThis.fetch;
    try {
        globalThis.fetch = async () =>
            new Response(
                JSON.stringify([
                    {
                        project_id: "project-uuid",
                        name: "Lab",
                        description: null,
                        created_at: "2026-10-16T00:00:00Z",
                    },
                ]),
            );
        const projects = await api.fetchProjects();
        check("Controller project_id maps to dashboard ID", () =>
            assert.equal(projects[0].id, "project-uuid"),
        );

        const lbProject = TEST_PROJECTS[0];
        const originalLB = lbProject.load_balancer;
        const nextLB = { ...originalLB, algorithm: "least_in_flight" };
        const lbDraft = editLB(null, originalLB, nextLB);
        const lbForm = lbFormState(lbDraft, originalLB);
        let lbRequest;
        globalThis.fetch = async (url, init) => {
            lbRequest = { url, method: init.method, body: JSON.parse(init.body) };
            return Response.json({ project_id: lbProject.id, load_balancer: lbRequest.body.load_balancer });
        };
        const savedLB = await api.updateProject(lbProject.id, {
            load_balancer: lbForm.value, expected_load_balancer: lbDraft.original,
        });
        check("Saving the selected algorithm sends only the intended change with its original configuration", () => {
            assert.ok(lbForm.canSave);
            assert.ok(lbRequest.url.endsWith("/projects/" + lbProject.id));
            assert.equal(lbRequest.method, "PATCH");
            assert.deepEqual(lbRequest.body, { load_balancer: nextLB, expected_load_balancer: originalLB });
            assert.deepEqual(savedLB.load_balancer, nextLB);
        });

        globalThis.fetch = async url => {
            const query = new URL(url, "http://dashboard.test").searchParams;
            const offset = Number(query.get("offset"));
            return new Response(JSON.stringify({ total: 3, items:
                offset === 0 ? [{ id: "a" }, { id: "b" }] : [{ id: "c" }] }));
        };
        const allRules = await api.fetchDefenseActions({ limit: 2, status: "APPLIED", allPages: true });
        const firstPage = await api.fetchIncidents({ limit: 2 });
        check("Active rule paging preserves single-page incident requests", () => {
            assert.deepEqual(allRules.map(row => row.id), ["a", "b", "c"]);
            assert.equal(firstPage.length, 2);
        });

        let sentWhitelistBody = null;
        globalThis.fetch = async (_url, init) => {
            sentWhitelistBody = JSON.parse(String(init?.body ?? "{}"));
            return new Response(JSON.stringify({
                id: "wl-live-1",
                project_id: "project-uuid",
                ip_or_cidr: "203.0.113.0/24",
                description: "Office",
                created_at: "2026-10-16T00:00:00Z",
            }));
        };
        const createdWl = await api.createWhitelist("project-uuid", "203.0.113.0/24", "Office");
        check("createWhitelist sends ip_or_cidr and normalizes cidr response", () => {
            assert.equal(sentWhitelistBody.ip_or_cidr, "203.0.113.0/24");
            assert.equal(sentWhitelistBody.cidr, undefined);
            assert.equal(createdWl.cidr, "203.0.113.0/24");
        });

        let sentPolicyPatchBody = null;
        globalThis.fetch = async (_url, init) => {
            sentPolicyPatchBody = JSON.parse(String(init?.body ?? "{}"));
            return new Response(JSON.stringify({
                id: "pol-live-1",
                project_id: "project-uuid",
                name: "SYN Block",
                event_type: "syn_flood_detector",
                action_type: "BLOCK_IP_NFTABLES",
                target_params: {},
                is_auto_execute: true,
                cooldown_seconds: 60,
                block_duration_seconds: 1800,
                enabled: false,
            }));
        };
        const updatedPol = await api.updatePolicy("pol-live-1", { is_active: false });
        check("updatePolicy maps is_active to enabled wire field", () => {
            assert.equal(sentPolicyPatchBody.enabled, false);
            assert.equal(sentPolicyPatchBody.is_active, undefined);
            assert.equal(updatedPol.is_active, false);
        });

        check("LoadBalancerView renders animated topology for LB project and CTA for standalone project", () => {
            const prodProj = TEST_PROJECTS[0];
            const prodNodes = TEST_NODES.filter((n) => n.project_id === prodProj.id);
            const liveLbStatus = {
                project_id: prodProj.id,
                enabled: true,
                lb_url: "http://192.168.1.5:8080",
                algorithm: "round_robin",
                reachable: true,
                sync_status: "synced",
                sync_message: null,
                health_check: {
                    enabled: true,
                    path: "/health",
                    interval_seconds: 10,
                    failure_threshold: 3,
                    success_threshold: 2,
                },
                total_backends: 2,
                healthy_backends: 2,
                routable_backends: 2,
                admin_disabled_backends: 0,
                total_in_flight: 1,
                total_requests: 120,
                total_success: 120,
                total_errors: 0,
                backends: [
                    {
                        name: "api-gateway-node",
                        url: "http://10.0.1.15:8080",
                        node_id: "node-api-01",
                        weight: 1,
                        health_path: "/health",
                        is_healthy: true,
                        admin_enabled: true,
                        health_state: "healthy",
                        in_flight: 1,
                        total_requests: 60,
                        success_requests: 60,
                        error_requests: 0,
                        consecutive_successes: 3,
                        consecutive_failures: 0,
                        last_health_check_at: "2026-11-24T10:00:00Z",
                        last_health_error: null,
                    },
                    {
                        name: "worker-celery-pool",
                        url: "http://10.0.1.25:8080",
                        node_id: "node-api-02",
                        weight: 1,
                        health_path: "/health",
                        is_healthy: true,
                        admin_enabled: true,
                        health_state: "healthy",
                        in_flight: 0,
                        total_requests: 60,
                        success_requests: 60,
                        error_requests: 0,
                        consecutive_successes: 3,
                        consecutive_failures: 0,
                        last_health_check_at: "2026-11-24T10:00:00Z",
                        last_health_error: null,
                    },
                ],
            };
            const renderLB = (initialStatus, projectNodes = prodNodes, project = prodProj) => renderToStaticMarkup(createElement(LoadBalancerView, {
                project,
                projectNodes,
                initialStatus,
                onOpenConfig: noop,
                onUpdateProjectLB: async () => prodProj,
                onUpdateNode: async () => prodNodes[0],
                onNotify: noop,
            }));
            const lbHtml = renderLB(liveLbStatus);
            const drainButtons = html => [...html.matchAll(/<button([^>]*)>(Tạm rút|Bật lại)<\/button>/g)]
                .map(([, attrs, label]) => [label, attrs.includes("disabled")]);
            assert.deepEqual(drainButtons(lbHtml), [["Tạm rút", false], ["Tạm rút", false]]);
            const switched = { ...prodProj, load_balancer: { ...prodProj.load_balancer, algorithm: "least_in_flight" } };
            const switching = renderLB(liveLbStatus, prodNodes, switched);
            assert.ok(switching.includes("Đang chờ LB xác nhận Least In-Flight"));
            assert.ok(!switching.includes("LB Đang hoạt động"));
            assert.ok(!switching.includes("Round Robin"));
            assert.deepEqual(drainButtons(switching), [["Tạm rút", true], ["Tạm rút", true]]);
            const applied = { ...liveLbStatus, algorithm: "least_in_flight" };
            const live = renderLB(applied, prodNodes, switched);
            assert.ok(live.includes("LB Đang hoạt động") && live.includes("<strong>Least In-Flight</strong>"));
            assert.ok(!live.includes("Round Robin"));
            for (const sync_status of ["pending", "unreachable", "error"]) {
                const waiting = renderLB({ ...applied, sync_status, reachable: sync_status !== "unreachable" }, prodNodes, switched);
                assert.ok(!waiting.includes("<strong>Least In-Flight</strong>"));
                assert.ok(!waiting.includes("LB Đang hoạt động"));
            }
            const drained = {
                ...liveLbStatus, routable_backends: 1,
                backends: [liveLbStatus.backends[0], { ...liveLbStatus.backends[1], admin_enabled: false }],
            };
            assert.deepEqual(drainButtons(renderLB(drained)), [["Tạm rút", true], ["Bật lại", false]]);
            assert.deepEqual(drainButtons(renderLB({ ...drained, sync_status: "pending" })),
                [["Tạm rút", true], ["Bật lại", true]]);
            const checking = renderLB({
                ...drained, backends: [drained.backends[0], {
                    ...drained.backends[1], admin_enabled: true, is_healthy: false, health_state: "checking",
                }],
            });
            assert.ok(checking.includes("Đang kiểm tra"));
            assert.deepEqual(drainButtons(checking), [["Tạm rút", true], ["Tạm rút", false]]);
            assert.ok(!lbHtml.includes("Tự động cập nhật trạng thái LB"));
            assert.ok(!lbHtml.includes("Lần đọc Controller thành công"));
            assert.ok(!lbHtml.includes("Cập nhật lúc"), "No timestamp before the first successful refresh");
            assert.ok(!lbHtml.includes("Chi tiết / Lỗi gần nhất"));
            assert.ok(!lbHtml.includes("Đang phản hồi bình thường"));
            assert.ok(lbHtml.includes("OK (3 liên tiếp)"));
            const probeHtml = (probe) => renderLB({
                ...liveLbStatus,
                backends: [{ ...liveLbStatus.backends[0], consecutive_successes: 0, ...probe }],
            });
            for (const failures of [1, 376]) {
                const failed = probeHtml({
                    is_healthy: failures < 3, consecutive_failures: failures,
                    last_health_error: "Timed out after 1.0s",
                });
                assert.ok(failed.includes(`Lỗi ${failures}/3</span><small class="lb-probe-detail">Hết thời gian phản hồi (1 giây)</small></td>`));
            }
            assert.ok(probeHtml({ is_healthy: false, consecutive_successes: 1 }).includes("Đang phục hồi"));
            assert.ok(!probeHtml({ is_healthy: false }).includes("Lỗi 0/3"));
            assert.ok(lbHtml.includes("Luồng phân phối tải trực tiếp"));
            assert.ok(lbHtml.includes("lb-connector-svg"));
            assert.ok(!lbHtml.includes("animateMotion"));
            assert.ok(!lbHtml.includes("lb-packet-dot"), "No motion from historical counters");
            assert.ok(!lbHtml.includes("lb-hub-pulse-ring"));
            for (const removed of ["SENTINELX LB HUB", "NGUỒN TRUY CẬP", "lb-lane-cut-badge"]) {
                assert.ok(!lbHtml.includes(removed), removed);
            }
            for (const [status, overrides, expected] of [
                ["offline", {}, "Mất kết nối"],
                ["online", {}, "Lỗi dịch vụ"],
                ["offline", { admin_enabled: false }, "Tạm ngắt"],
                ["online", { admin_enabled: false, is_healthy: true }, "Tạm ngắt"],
                ["online", { health_state: "recovering" }, "Đang phục hồi"],
                ["online", { health_state: "unknown" }, "Chờ đồng bộ"],
            ]) {
                const backend = { ...liveLbStatus.backends[0], is_healthy: false, health_state: "unhealthy", ...overrides };
                const html = renderLB({ ...liveLbStatus, backends: [backend] }, prodNodes.map(n => ({ ...n, status })));
                assert.equal(html.match(/lb-lane-cut-badge[^>]*>([^<]+)/)?.[1], expected);
                assert.equal(html.match(/lb-state-pill[^>]*>([^<]+)/)?.[1], expected);
            }
            assert.ok(lbHtml.includes(">Client<"));
            assert.match(lbHtml, /<strong>Client<\/strong>.*Internet \/ LAN.*→ 192\.168\.1\.5:8080.*Tổng request.*>120<\/b>/);
            assert.ok(lbHtml.includes("HTTP Reverse Proxy"));
            assert.ok(lbHtml.includes("Round Robin"));
            assert.ok(!lbHtml.includes("lb-algo-segmented"));
            assert.ok(!lbHtml.includes("Pool đã đồng bộ"));
            assert.ok(!lbHtml.includes("Least In-Flight"));
            assert.ok(lbHtml.includes("api-gateway-node"));
            assert.ok(lbHtml.includes('lb-state-pill tone-ok">Sẵn sàng'));
            assert.ok(lbHtml.includes('role="switch"'));
            assert.ok(lbHtml.includes("lb-slider-track is-on"));
            assert.ok(lbHtml.includes("Ổn định"));
            assert.ok(!lbHtml.includes(">Đồng bộ</button>"));

            const dbProj = TEST_PROJECTS[2];
            const dbNodes = TEST_NODES.filter((n) => n.project_id === dbProj.id);
            const emptyLbHtml = renderToStaticMarkup(createElement(LoadBalancerView, {
                project: dbProj,
                projectNodes: dbNodes,
                onOpenConfig: noop,
                onGoToHosts: noop,
                onUpdateProjectLB: async () => dbProj,
                onUpdateNode: async () => dbNodes[0],
            }));
            assert.ok(emptyLbHtml.includes('role="switch"'));
            assert.ok(emptyLbHtml.includes("Tắt"));
            assert.ok(emptyLbHtml.includes("Luồng phân phối tải trực tiếp"));
            assert.ok(emptyLbHtml.includes("Kiểm tra tình trạng máy chủ"));
            assert.ok(emptyLbHtml.includes("Chọn máy chủ vào Pool"));
            assert.ok(!emptyLbHtml.includes("lb-picker-box"));
            assert.ok(!emptyLbHtml.includes("Đăng ký thêm máy chủ"));

            const pickerModalHtml = renderToStaticMarkup(createElement(LBPoolPickerModal, {
                isOpen: true,
                projectName: dbProj.name,
                eligibleNodes: dbNodes.filter((n) => n.status === "online"),
                unavailableCount: 1,
                onClose: noop,
                onConfirmAdd: async () => {},
            }));
            assert.ok(pickerModalHtml.includes("lb-node-metric-card"));
            assert.ok(pickerModalHtml.includes("pg-primary-cluster"));
            assert.ok(pickerModalHtml.includes("CPU"));
            assert.ok(pickerModalHtml.includes("RAM"));
            assert.ok(pickerModalHtml.includes("IP dịch vụ"));
            assert.ok(!pickerModalHtml.includes("backup-storage-nas"));
            assert.ok(pickerModalHtml.includes("Ẩn 1 máy chưa kết nối hoặc chưa có IP"));

            const emptyPickerModalHtml = renderToStaticMarkup(createElement(LBPoolPickerModal, {
                isOpen: true,
                projectName: dbProj.name,
                eligibleNodes: [],
                unavailableCount: 0,
                onClose: noop,
                onConfirmAdd: async () => {},
            }));
            assert.ok(emptyPickerModalHtml.includes("Mọi máy chủ của dự án đã nằm trong LB Pool"));
            assert.ok(!emptyPickerModalHtml.includes("Chọn thẻ máy chủ để thêm vào Pool"));
            assert.ok(!emptyPickerModalHtml.includes("Tới trang Máy chủ"));
        });

        check("LB modals and node creation stay clean without duplicate LB fields", () => {
            const addProjHtml = renderToStaticMarkup(createElement(AddProjectModal, {
                isOpen: true,
                onClose: noop,
                onCreateProject: async () => TEST_PROJECTS[0],
            }));
            assert.ok(addProjHtml.includes("Tên dự án"));
            assert.ok(!addProjHtml.includes("Bật Load Balancer"));

            const original = TEST_PROJECTS[0].load_balancer;
            const remote = { ...original, algorithm: "least_in_flight" };
            const draft = editLB(null, original, { ...original, failure_threshold: 4 });
            assert.equal(lbFormState(null, remote).value.algorithm, remote.algorithm);
            assert.equal(lbFormState(draft, { ...original }).canSave, true);
            const conflict = lbFormState(draft, remote);
            assert.equal(conflict.conflict, true);
            assert.equal(conflict.value.failure_threshold, 4);
            assert.equal(conflict.canSave, false);
            assert.equal(editLB(draft, original, original), null);
            for (const bad of [{ health_path: "//host" }, { health_path: "/a b" },
                { failure_threshold: 1.5 }, { success_threshold: 21 }, { health_interval_seconds: NaN }]) {
                assert.equal(lbFormState(editLB(null, original, { ...original, ...bad }), original).canSave, false);
            }
            const editLbHtml = renderToStaticMarkup(createElement(ProjectLBConfigModal, {
                isOpen: true,
                project: TEST_PROJECTS[0],
                mode: "lb",
                pathOverrides: 3,
                onClose: noop,
                onSave: async () => {},
            }));
            for (const label of ["Cấu hình cân bằng tải", "Đường dẫn kiểm tra", "Chu kỳ kiểm tra",
                "Số lần thất bại liên tiếp", "Số lần thành công liên tiếp", "Thuật toán chia tải",
                "Round Robin", "Least In-Flight", "3 máy chủ dùng đường dẫn riêng"]) {
                assert.ok(editLbHtml.includes(label), label);
            }
            assert.ok(!editLbHtml.includes("Cấu hình nâng cao"));
            assert.ok(!editLbHtml.includes("Địa chỉ quản trị LB"));
            assert.ok(!editLbHtml.includes(original.lb_url));
            assert.ok(!editLbHtml.includes("Bật Load Balancer"));

            const editProjInfoHtml = renderToStaticMarkup(createElement(ProjectLBConfigModal, {
                isOpen: true,
                project: TEST_PROJECTS[0],
                mode: "project",
                onClose: noop,
                onSave: async () => {},
            }));
            assert.ok(editProjInfoHtml.includes("Tên dự án"));
            assert.ok(!editProjInfoHtml.includes("Endpoint LB riêng"));

            const addNodeHtml = renderToStaticMarkup(createElement(AddNodeModal, {
                projects: TEST_PROJECTS,
                selectedProjectId: TEST_PROJECTS[0].id,
                isOpen: true,
                onClose: noop,
                onNodeCreated: noop,
            }));
            assert.ok(addNodeHtml.includes("Thêm máy chủ Linux"));
            assert.match(addNodeHtml, />Tên hiển thị\s*<input\b[^>]*placeholder="Mặc định dùng hostname của máy"/);
            assert.ok(!addNodeHtml.includes("Controller URL") && !addNodeHtml.includes("192.168.1.15"));
            assert.ok(!addNodeHtml.includes("Vai trò trong cụm Load Balancer"));
        });

        check("Summary strip shows LB only when project LB is enabled", () => {
            const prodProj = TEST_PROJECTS[0];
            const prodNodes = TEST_NODES.filter((n) => n.project_id === prodProj.id);
            const kpiWithLb = renderToStaticMarkup(createElement(KPICards, {
                nodes: prodNodes,
                activeProject: prodProj,
                isLoading: false,
                onOpenLoadBalancer: noop,
            }));
            assert.ok(kpiWithLb.includes("summary-line"));
            assert.equal((kpiWithLb.match(/<button/g) ?? []).length, 4);
            assert.ok(kpiWithLb.includes("Cân bằng tải"));
            assert.ok(kpiWithLb.includes("Đang kiểm tra"));
            const ready = renderToStaticMarkup(createElement(KPICards, {
                nodes: prodNodes, activeProject: prodProj, isLoading: false,
                status: { project_id: prodProj.id, enabled: true, sync_status: "synced",
                    reachable: true, total_backends: 2, routable_backends: 2, algorithm: "round_robin" },
            }));
            assert.ok(ready.includes("Round Robin"));

            const dbProj = TEST_PROJECTS[2];
            const kpiWithoutLb = renderToStaticMarkup(createElement(KPICards, {
                nodes: [node],
                activeProject: dbProj,
                isLoading: false,
            }));
            assert.ok(kpiWithoutLb.includes("summary-line"));
            assert.equal((kpiWithoutLb.match(/<button/g) ?? []).length, 3);
            assert.ok(!kpiWithoutLb.includes("Cân bằng tải"));
        });

        check("AgentInstallSection generates safe Linux bundle commands and dev fallback cleanly", () => {
            const bundleInfo = {
                available: true,
                release: "0.1.0-deadbeefcafe",
                filename: "sentinelx-agent-0.1.0-deadbeefcafe.tar.gz",
                sha256: "a".repeat(64),
                size_bytes: 58368,
                download_path: "/api/v1/system/agent-bundle/download",
            };
            const linuxCmd = buildLinuxBundleCommand({
                controllerUrl: "http://192.168.1.10:8000/",
                nodeId: "node-uuid-01",
                bundleInfo,
            });
            assert.ok(linuxCmd.includes("http://192.168.1.10:8000/api/v1/system/agent-bundle/download"));
            assert.ok(linuxCmd.includes("sha256sum -c -"));
            assert.ok(linuxCmd.includes("manage.py install"));
            assert.ok(linuxCmd.includes("manage.py enroll"));
            assert.ok(linuxCmd.includes("manage.py restart"));
            assert.ok(!linuxCmd.includes("secret-token"));

            const level2Cmd = buildLinuxBundleCommand({
                controllerUrl: "http://100.64.0.10:8000/",
                nodeId: "node-uuid-01",
                bundleInfo,
                options: {
                    enableCapture: true,
                    networkInterface: "tailscale0",
                    enableDefense: true,
                    forceEnroll: true,
                },
            });
            assert.ok(level2Cmd.includes("--enable-capture"));
            assert.ok(level2Cmd.includes("--network-interface 'tailscale0'"));
            assert.ok(level2Cmd.includes("--enable-defense"));
            assert.ok(level2Cmd.includes("manage.py enroll --force"));
            assert.ok(!level2Cmd.includes("secret-token"));

            const devCmd = buildDevUvCommand({
                controllerUrl: "http://192.168.1.10:8000",
                nodeId: "node-uuid-01",
                token: "secret-token",
                options: {
                    enableCapture: true,
                    networkInterface: "tailscale0",
                    enableDefense: true,
                },
            });
            assert.ok(devCmd.includes("SENTINELX_ENROLLMENT_TOKEN='secret-token'"));
            assert.ok(devCmd.includes("SENTINELX_NETWORK_CAPTURE_ENABLED=true"));
            assert.ok(devCmd.includes("SENTINELX_NETWORK_INTERFACE='tailscale0'"));
            assert.ok(devCmd.includes("SENTINELX_DEFENSE_EXECUTOR_TYPE='nftables'"));
            assert.ok(!devCmd.includes("SENTINELX_AGENT__"));
            assert.ok(devCmd.includes("uv run python -m sentinelx_agent.main"));

            const sectionHtml = renderToStaticMarkup(createElement(AgentInstallSection, {
                nodeId: "node-uuid-01",
                token: "secret-token",
                controllerUrl: "http://192.168.1.10:8000",
                bundleInfo,
            }));
            assert.ok(sectionHtml.includes("Linux · systemd"));
            assert.ok(sectionHtml.includes("Sao chép lệnh cài đặt"));
            assert.ok(!sectionHtml.includes("secret-token"));
            const oneCommand = buildLinuxBundleCommand({
                nodeId: "node-uuid-01", controllerUrl: "http://100.64.0.10:8000",
                bundleInfo, token: "secret-token", options: { enableCapture: true, enableDefense: true },
            });
            assert.ok(oneCommand.includes("sha256sum -c -") && oneCommand.includes("umask 077"));
            assert.ok(oneCommand.includes("--token-file") && !oneCommand.includes("--no-start"));
            assert.ok(!oneCommand.split("manage.py install")[1].includes("secret-token"));
            assert.ok(oneCommand.includes("--enable-defense") && oneCommand.includes("--enable-capture"));
        });

        check("Clear filters underlines the label on pointer hover and keyboard focus", () => {
            assert.match(appCss, /\.clear-filters:is\(:hover, :focus-visible\) > span\s*\{[^}]*text-decoration:\s*underline/);
        });

        check("Security empty states, LB pill nowrap and sidebar scroll are consistent", () => {
            assert.match(appCss, /\.empty-state-card\s*\{[^}]*align-items:\s*center/s);
            assert.match(appCss, /\.sidebar-scroll\s*\{[^}]*overflow-y:\s*auto/s);
            assert.match(appCss, /\.project-lb-pill\s*\{[^}]*white-space:\s*nowrap/s);

            const emptyDefense = renderToStaticMarkup(createElement(DefenseView, {
                selectedProjectId: TEST_PROJECTS[0].id,
                nodes: [node],
                initialActions: [],
            }));
            assert.ok(emptyDefense.includes("empty-state-card"));

            const emptyPolicies = renderToStaticMarkup(createElement(PoliciesView, {
                selectedProjectId: TEST_PROJECTS[0].id,
                projects: TEST_PROJECTS,
                initialWhitelist: [],
                initialPolicies: [],
            }));
            assert.ok(emptyPolicies.includes("empty-state-card"));

        });

        check("Node details only offer Agent registration for unenrolled hosts", () => {
            const renderDetail = (status) => renderToStaticMarkup(createElement(NodeDetailModal, {
                node: { ...node, status, last_seen: status === "unenrolled" ? null : node.last_seen },
                isOpen: true,
                onClose: noop,
                onUpdateNode: async () => node,
                onDeleteNode: async () => {},
            }));
            for (const status of ["online", "offline", "unenrolled"]) {
                const detail = renderDetail(status);
                assert.doesNotMatch(detail, /Khả năng vận hành Agent|Heartbeat xác nhận|Xem mẫu dữ liệu/);
                assert.equal(detail.includes("Cài đặt Agent"), status === "unenrolled");
                assert.equal(detail.includes("Tạo lệnh cài đặt"), status === "unenrolled");
                assert.ok(detail.includes("Đổi tên hiển thị"));
                assert.doesNotMatch(detail, /Sửa Hostname|edit-host|edit-ip/);
                assert.ok(detail.includes("Xóa máy chủ"));
                assert.ok(detail.includes("Đóng chi tiết"));
            }
        });

        check("Node label travels across views while hostname and IP stay visible in details", () => {
            const named = { ...node, display_name: "Máy chủ ứng dụng" };
            const detail = renderToStaticMarkup(createElement(NodeDetailModal, {
                node: named, isOpen: true, onClose: noop, onUpdateNode: async () => named,
            }));
            assert.match(detail, /<h2[^>]*>Máy chủ ứng dụng<\/h2>/);
            assert.ok(detail.includes(node.hostname) && detail.includes(node.ip_address));
            const overview = renderToStaticMarkup(createElement(InfrastructureOverview, {
                nodes: [named], now: Date.now(), isConnected: true,
            }));
            assert.ok(overview.includes("Chi tiết Máy chủ ứng dụng"));
            assert.equal(filterEvents(eventFixture, [named], "all", named.display_name).length, useful.length);
            assert.equal(filterEvents(eventFixture, [named], "all", node.hostname).length, useful.length);
        });

        check("Level-2 multi-host UI contracts: extra_context events, realtime alerts, empty project presets, and loopback warning", () => {
            assert.equal(isValidIpLiteral("192.168.1.15"), true);
            assert.equal(isValidIpLiteral("100.64.0.12"), true);
            assert.equal(isValidIpLiteral("fd00::1"), true);
            assert.equal(isValidIpLiteral("::::"), false);
            assert.equal(isValidIpLiteral("testserver"), false);

            const synDetectMsg = formatRealtimeMessage({
                event: "detection_alert",
                timestamp: "2026-11-25T10:00:00Z",
                data: {
                    severity: "CRITICAL",
                    details: {
                        attack_type: "SYN_FLOOD",
                        source_ip: "203.0.113.88",
                        syn_count: 320,
                    },
                },
            });
            assert.ok(synDetectMsg.includes("SYN Flood"));
            assert.ok(synDetectMsg.includes("203.0.113.88"));
            assert.ok(synDetectMsg.includes("320 SYN"));
            assert.ok(!synDetectMsg.includes("Tài nguyên"));

            const scanDetectMsg = formatRealtimeMessage({
                event: "detection_alert",
                timestamp: "2026-11-25T10:00:05Z",
                data: {
                    severity: "HIGH",
                    details: {
                        attack_type: "PORT_SCAN",
                        source_ip: "198.51.100.55",
                        extra_context: { ports_scanned_count: 64 },
                    },
                },
            });
            assert.ok(scanDetectMsg.includes("Dò quét cổng"));
            assert.ok(scanDetectMsg.includes("64 cổng"));

            const unblockCreatedMsg = formatRealtimeMessage({
                event: "defense_action_created",
                timestamp: "2026-11-25T10:01:00Z",
                data: {
                    action_type: "UNBLOCK_IP_NFTABLES",
                    target_ip: "203.0.113.88",
                },
            });
            assert.ok(unblockCreatedMsg.includes("Xếp hàng gỡ chặn"));

            const blockCreatedPayloadDur = formatRealtimeMessage({
                event: "defense_action_created",
                timestamp: "2026-11-25T10:01:02Z",
                data: {
                    action_type: "BLOCK_IP_NFTABLES",
                    target_ip: "203.0.113.88",
                    command_payload: { duration_seconds: 600 },
                },
            });
            assert.ok(blockCreatedPayloadDur.includes("trong 10 phút"));

            const appliedUnblockMsg = formatRealtimeMessage({
                event: "defense_action_updated",
                timestamp: "2026-11-25T10:01:05Z",
                data: {
                    action_type: "UNBLOCK_IP_NFTABLES",
                    status: "APPLIED",
                    target_ip: "203.0.113.88",
                },
            });
            assert.ok(appliedUnblockMsg.includes("Đã gỡ chặn IP 203.0.113.88"));

            const cpuInc = TEST_INCIDENTS.find((i) => i.id === "inc-cpu-410") ?? TEST_INCIDENTS[0];
            const cpuWireModal = renderToStaticMarkup(createElement(IncidentDetailModal, {
                incident: cpuInc,
                nodes: TEST_NODES,
                policies: TEST_POLICIES,
                isOpen: true,
                onClose: noop,
                initialDetail: {
                    ...cpuInc,
                    events: [
                        {
                            id: "ev-wire-cpu-1",
                            incident_id: cpuInc.id,
                            node_id: cpuInc.node_id,
                            detector_name: "cpu_threshold_detector",
                            severity: "CRITICAL",
                            attacker_ip: null,
                            confidence_score: 0.96,
                            detected_at: "2026-11-25T10:00:00Z",
                            details: {
                                metric_name: "cpu_percent",
                                current_value: 98.4,
                                threshold_value: 95.0,
                                consecutive_samples: 3,
                                extra_context: {
                                    process_name: "stress-ng",
                                    pid: 4120,
                                    process_count: 4,
                                    process_cpu_percent: 96.2,
                                },
                            },
                        },
                        {
                            id: "ev-wire-spike-2",
                            incident_id: cpuInc.id,
                            node_id: cpuInc.node_id,
                            detector_name: "traffic_spike_detector",
                            severity: "HIGH",
                            attacker_ip: "198.51.100.99",
                            confidence_score: 0.92,
                            detected_at: "2026-11-25T10:00:10Z",
                            details: {
                                attack_type: "UDP_FLOOD",
                                source_ip: "198.51.100.99",
                                destination_ip: "10.0.1.15",
                                protocol: "udp",
                                packet_count: 14500,
                                byte_count: 62914560,
                                syn_count: 0,
                                ack_count: 0,
                                targeted_ports: [53],
                                extra_context: {
                                    packets_per_second: 1450,
                                    bytes_per_second: 6291456,
                                },
                            },
                        },
                    ],
                },
            }));
            assert.ok(cpuWireModal.includes("stress-ng"));
            assert.ok(cpuWireModal.includes("PID: 4120"));
            assert.ok(cpuWireModal.includes("4 workers"));
            assert.ok(cpuWireModal.includes("96.2% / 98.4% CPU"));
            assert.ok(cpuWireModal.includes("1.450 pps"));
            assert.ok(cpuWireModal.includes("6.0 MB/s"));

            const polTabHtml = renderToStaticMarkup(createElement(PoliciesView, {
                selectedProjectId: TEST_PROJECTS[0].id,
                projects: TEST_PROJECTS,
                initialTab: "policies",
                initialPolicies: TEST_POLICIES.map((p) =>
                    p.id === "pol-cpu-01" ? { ...p, is_active: true } : p
                ),
                initialWhitelist: TEST_WHITELIST,
            }));
            assert.ok(polTabHtml.includes("Điều kiện phát hiện"));
            assert.ok(polTabHtml.includes("Thời gian nghỉ"));

            const emptyProjectSettingsHtml = renderToStaticMarkup(createElement(SettingsView, {
                selectedProjectId: TEST_PROJECTS[0].id,
                projects: TEST_PROJECTS,
                nodes: [],
            }));
            assert.ok(emptyProjectSettingsHtml.includes("Chưa có máy chủ"));
            assert.ok(emptyProjectSettingsHtml.includes(">Lưu thay đổi</button>"));

            const bundleInfo = {
                available: true,
                release: "0.1.0-deadbeefcafe",
                filename: "sentinelx-agent-0.1.0-deadbeefcafe.tar.gz",
                sha256: "a".repeat(64),
                size_bytes: 58368,
                download_path: "/api/v1/system/agent-bundle/download",
            };
            const loopbackInstallHtml = renderToStaticMarkup(createElement(AgentInstallSection, {
                nodeId: "node-uuid-01",
                token: "secret-token",
                controllerUrl: "http://localhost:8000",
                bundleInfo,
            }));
            assert.ok(loopbackInstallHtml.includes("Cần cấu hình địa chỉ Controller"));

            const tailscaleInstallHtml = renderToStaticMarkup(createElement(AgentInstallSection, {
                nodeId: "node-uuid-01",
                token: "secret-token",
                controllerUrl: "http://100.64.0.10:8000",
                bundleInfo,
            }));
            assert.ok(!tailscaleInstallHtml.includes("Cần cấu hình địa chỉ Controller"));
        });
    } finally {
        globalThis.fetch = originalFetch;
    }
    console.log(`\n${passed} UI smoke checks passed.`);
} finally {
    await server.close();
    await rm(cacheDir, { recursive: true, force: true });
    delete globalThis.window;
}
