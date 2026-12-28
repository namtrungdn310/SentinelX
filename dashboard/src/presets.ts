import type { PresetProfileType, TelemetryDetectionPreset } from "./types";

export const TELEMETRY_PRESETS: Record<PresetProfileType, TelemetryDetectionPreset> = {
  balanced: {
    name: "Cân bằng",
    telemetry_interval_seconds: 5.0,
    network_window_seconds: 10,
    network_step_seconds: 5,
  },
  high_sensitivity: {
    name: "Độ nhạy cao",
    telemetry_interval_seconds: 2.0,
    network_window_seconds: 6,
    network_step_seconds: 2,
  },
  resource_saving: {
    name: "Tiết kiệm tài nguyên",
    telemetry_interval_seconds: 10.0,
    network_window_seconds: 20,
    network_step_seconds: 10,
  },
};
