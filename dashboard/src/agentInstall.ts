import type { AgentBundleInfo } from "./types";

export type AgentInstallMode = "bundle" | "dev";

interface LinuxBundleInstallOptions {
  enableCapture?: boolean;
  networkInterface?: string;
  enableDefense?: boolean;
  forceEnroll?: boolean;
}

const SAFE_IFACE_PATTERN = /^[a-zA-Z0-9_.:-]{1,15}$/;

function sanitizeLinuxInterface(raw: string | undefined): string {
  const cleaned = (raw ?? "").trim();
  return SAFE_IFACE_PATTERN.test(cleaned) ? cleaned : "";
}

export function getDefaultAgentControllerUrl(): string {
  if (import.meta.env.VITE_AGENT_CONTROLLER_URL) {
    return import.meta.env.VITE_AGENT_CONTROLLER_URL;
  }
  const protocol = typeof window !== "undefined" ? window.location.protocol : "http:";
  const hostname = typeof window !== "undefined" ? window.location.hostname : "127.0.0.1";
  return `${protocol}//${hostname}:8000`;
}

function normalizeControllerBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

function shellQuote(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

export function formatBundleSize(sizeBytes: number | null): string {
  if (sizeBytes === null || sizeBytes <= 0) return "";
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  const kb = sizeBytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

export function buildLinuxBundleCommand(params: {
  controllerUrl: string;
  nodeId: string;
  bundleInfo: AgentBundleInfo | null;
  token?: string;
  options?: LinuxBundleInstallOptions;
}): string {
  const baseUrl = normalizeControllerBaseUrl(params.controllerUrl);
  const downloadPath = params.bundleInfo?.download_path || "/api/v1/system/agent-bundle/download";
  const downloadUrl = `${baseUrl}${downloadPath.startsWith("/") ? "" : "/"}${downloadPath}`;
  const opts = params.options;
  const iface = sanitizeLinuxInterface(opts?.networkInterface);

  if (params.token) {
    const info = params.bundleInfo;
    if (!info?.available || !info.release || !info.filename || !info.sha256) {
      throw new Error("Chưa có gói Agent đã xác minh");
    }
    const flags = [
      "sudo python3 manage.py install",
      "--controller-url", shellQuote(baseUrl),
      "--node-id", shellQuote(params.nodeId),
      '--uv "$(command -v uv)"',
      '--token-file "$work/token"',
    ];
    if (opts?.enableCapture) {
      flags.push("--enable-capture");
      if (iface) flags.push("--network-interface", shellQuote(iface));
    }
    if (opts?.enableDefense) flags.push("--enable-defense");
    // One subshell. Ignore-space shells omit it from history. Never put the token in sudo argv.
    const steps = [
      "set -eu", "umask 077", "sudo -v",
      'command -v uv >/dev/null || { echo "uv is required" >&2; exit 1; }',
      'work=$(mktemp -d)', `trap 'rm -rf -- "$work"' EXIT`, 'cd "$work"',
      `curl -fsSL -o agent.tar.gz ${shellQuote(downloadUrl)}`,
      `echo ${shellQuote(info.sha256 + "  agent.tar.gz")} | sha256sum -c -`,
      "tar -xzf agent.tar.gz", `cd ${shellQuote("sentinelx-agent-" + info.release)}`,
      `printf '%s' ${shellQuote(params.token)} > "$work/token"`,
      "umask 022", flags.join(" "),
    ];
    return ` ( ${steps.join("; ")} )`;
  }

  // A failed download/checksum/install aborts the whole pasted block.
  const lines: string[] = ["(", "set -eu"];
  if (
    params.bundleInfo?.available &&
    params.bundleInfo.filename &&
    params.bundleInfo.sha256 &&
    params.bundleInfo.release
  ) {
    const filename = params.bundleInfo.filename;
    const extractedDir = `sentinelx-agent-${params.bundleInfo.release}`;
    lines.push(
      `curl -fSLo ${shellQuote(filename)} ${shellQuote(downloadUrl)}`,
      `echo ${shellQuote(`${params.bundleInfo.sha256}  ${filename}`)} | sha256sum -c -`,
      `tar -xzf ${shellQuote(filename)} && cd ${shellQuote(extractedDir)}`,
    );
  } else {
    lines.push(
      `curl -fSLo 'sentinelx-agent.tar.gz' ${shellQuote(downloadUrl)}`,
      "tar -xzf 'sentinelx-agent.tar.gz' && cd sentinelx-agent-*",
    );
  }

  const installFlags: string[] = [
    `  --controller-url ${shellQuote(baseUrl)} \\`,
    `  --node-id ${shellQuote(params.nodeId)} \\`,
  ];
  if (opts?.enableCapture) {
    installFlags.push("  --enable-capture \\");
    if (iface) {
      installFlags.push(`  --network-interface ${shellQuote(iface)} \\`);
    }
  }
  if (opts?.enableDefense) {
    installFlags.push("  --enable-defense \\");
  }
  installFlags.push('  --uv "$(command -v uv)" --no-start');

  const enrollLine = opts?.forceEnroll
    ? "sudo python3 manage.py enroll --force"
    : "sudo python3 manage.py enroll";

  lines.push(
    "sudo python3 manage.py install \\",
    ...installFlags,
    enrollLine,
    "sudo python3 manage.py restart",
    ")",
  );
  return lines.join("\n");
}

export function buildDevUvCommand(params: {
  controllerUrl: string;
  nodeId: string;
  token: string;
  options?: LinuxBundleInstallOptions;
}): string {
  const baseUrl = normalizeControllerBaseUrl(params.controllerUrl);
  const opts = params.options;
  const iface = sanitizeLinuxInterface(opts?.networkInterface);
  const envLines = [
    `export SENTINELX_CONTROLLER_URL=${shellQuote(baseUrl)}`,
    `export SENTINELX_NODE_ID=${shellQuote(params.nodeId)}`,
    `export SENTINELX_ENROLLMENT_TOKEN=${shellQuote(params.token)}`,
  ];
  if (opts?.enableCapture) {
    envLines.push("export SENTINELX_NETWORK_CAPTURE_ENABLED=true");
    if (iface) {
      envLines.push(`export SENTINELX_NETWORK_INTERFACE=${shellQuote(iface)}`);
    }
  }
  if (opts?.enableDefense) {
    envLines.push("export SENTINELX_DEFENSE_EXECUTOR_TYPE='nftables'");
  }
  envLines.push("uv run python -m sentinelx_agent.main");
  return envLines.join("\n");
}

export function agentSetupError(controllerUrl: string, bundle: AgentBundleInfo | null) {
  try {
    const url = new URL(controllerUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
        url.search || url.hash || /^(localhost\.?|127\..*|0\.0\.0\.0|\[::1?\])$/i.test(url.hostname)) {
      return "Cần cấu hình địa chỉ Controller mà máy Linux có thể truy cập qua LAN hoặc Tailscale.";
    }
  } catch {
    return "Địa chỉ Controller chưa hợp lệ.";
  }
  if (!bundle?.available || !bundle.filename || !bundle.release || !bundle.sha256?.match(/^[a-f0-9]{64}$/i)) {
    return "Chưa tải được thông tin gói Agent. Kiểm tra Controller rồi mở lại cửa sổ này.";
  }
  return null;
}
