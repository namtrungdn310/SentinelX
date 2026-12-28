import { nodeAddresses, nodeLabel } from "./presentation";
import type { Node } from "./types";

type Groups = Record<string, string[]>;

// Deployment labels describe existing rules only. Never infer VMware or Tailscale
// ownership from a private address range or add an address from this setting.
function readLabels(): Map<string, string> {
  try {
    const value: unknown = JSON.parse(import.meta.env.VITE_PROTECTED_ADDRESS_LABELS || "{}");
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return new Map(Object.entries(value).filter((pair): pair is [string,string] =>
        typeof pair[1] === "string" && !!pair[1].trim()));
    }
  } catch {
    console.warn("Invalid VITE_PROTECTED_ADDRESS_LABELS");
  }
  return new Map();
}

const labels = readLabels();

export function systemAddresses(groups: Groups, names = labels) {
  return Object.entries(groups).flatMap(([group, addresses]) =>
    addresses.map(cidr => {
      const loopback = cidr === "127.0.0.0/8" || cidr === "::1/128";
      const role = group === "controller" ? (names.get(cidr) || "Controller SentinelX · Dashboard kết nối đến đây để lấy dữ liệu")
        : group === "lb" ? "Bộ cân bằng tải (LB) · Chia yêu cầu cho các máy chủ"
        : loopback ? "Kết nối trong cùng một máy · Các ứng dụng trên cùng máy liên lạc với nhau qua localhost"
        : names.get(cidr) || "Địa chỉ do quản trị viên cấu hình trên Controller";
      return { key: group + cidr, addresses: [cidr], role, scope: "Tất cả máy chủ" };
    }));
}

export function localAddresses(nodes: Node[]) {
  return nodes.flatMap(node => {
    const addresses = [...new Set([...nodeAddresses(node), node.ip_address, node.lb_backend_ip]
      .filter((ip): ip is string => !!ip))];
    return addresses.length ? [{
      key: node.id, addresses, role: "Máy chủ " + nodeLabel(node), scope: "Chỉ trên máy này",
    }] : [];
  });
}
