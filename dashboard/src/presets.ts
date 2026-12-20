import type { PresetProfileType, TelemetryDetectionPreset } from "./types";

export const TELEMETRY_PRESETS: Record<PresetProfileType, TelemetryDetectionPreset> = {
  balanced: {
    name: "Tiêu chuẩn (Balanced)",
    telemetry_interval_seconds: 5.0,
    cpu_overload_window_seconds: 15.0,
    network_window_seconds: 10,
    network_step_seconds: 5,
    agent_cpu_impact: "< 0.5% CPU máy chủ",
  },
  high_sensitivity: {
    name: "Nhạy cao (High Sensitivity)",
    telemetry_interval_seconds: 2.0,
    cpu_overload_window_seconds: 6.0,
    network_window_seconds: 6,
    network_step_seconds: 2,
    agent_cpu_impact: "~1.0 - 1.8% CPU máy chủ",
  },
  resource_saving: {
    name: "Tiết kiệm tài nguyên (Resource-Saving)",
    telemetry_interval_seconds: 10.0,
    cpu_overload_window_seconds: 30.0,
    network_window_seconds: 20,
    network_step_seconds: 10,
    agent_cpu_impact: "< 0.2% CPU máy chủ (siêu nhẹ)",
  },
};
