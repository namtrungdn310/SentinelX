import type { ProjectLBConfig } from "../types";

const algorithms = [
  ["round_robin", "Round Robin", "Lần lượt gửi yêu cầu đến từng máy chủ sẵn sàng."],
  ["least_in_flight", "Least In-Flight", "Ưu tiên máy chủ đang xử lý ít yêu cầu nhất."],
] as const;

const checks = [
  ["health_interval_seconds", "Chu kỳ kiểm tra", "giây", "Từ 0,5 đến 300 giây."],
  ["failure_threshold", "Số lần thất bại liên tiếp", "lần", "Tạm ngừng gửi yêu cầu đến máy chủ."],
  ["success_threshold", "Số lần thành công liên tiếp", "lần", "Cho phép máy chủ nhận lại yêu cầu."],
] as const;

export function ProjectLBTechnicalFields({
  idPrefix,
  value,
  onChange,
  pathOverrides,
  validPath,
  disabled,
}: {
  idPrefix: string;
  value: ProjectLBConfig;
  onChange: (next: ProjectLBConfig) => void;
  pathOverrides: number;
  validPath: boolean;
  disabled: boolean;
}) {
  return (
    <>
      <fieldset className="lb-algorithms" disabled={disabled}>
        <legend>Thuật toán chia tải</legend>
        <div>
          {algorithms.map(([algorithm, name, description]) => (
            <label key={algorithm}>
              <input
                type="radio"
                name={`${idPrefix}-algorithm`}
                value={algorithm}
                checked={value.algorithm === algorithm}
                onChange={() => onChange({ ...value, algorithm })}
              />
              <span>{name}<small>{description}</small></span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="lb-checks" disabled={disabled}>
        <legend>Kiểm tra tình trạng máy chủ</legend>
        <label>
          <span>Đường dẫn kiểm tra
            <small id={`${idPrefix}-path-hint`}>
              {pathOverrides
                ? `${pathOverrides} máy chủ dùng đường dẫn riêng, không chịu ảnh hưởng khi đổi mặc định.`
                : "Mặc định cho máy chủ chưa có đường dẫn riêng."}
            </small>
          </span>
          <input
            type="text"
            className="form-input"
            value={value.health_path}
            onChange={(e) => onChange({ ...value, health_path: e.target.value })}
            required
            maxLength={255}
            spellCheck={false}
            placeholder="/health"
            aria-invalid={!validPath}
            aria-label="Đường dẫn kiểm tra"
            aria-describedby={`${idPrefix}-path-hint`}
          />
        </label>
        {!validPath && <small className="lb-invalid" role="alert">Nhập đường dẫn như /health, không kèm tên miền, khoảng trắng, dấu # hoặc dấu gạch chéo ngược.</small>}
        {checks.map(([key, label, unit, note]) => {
          const interval = key === "health_interval_seconds";
          const min = interval ? 0.5 : 1;
          const max = interval ? 300 : 20;
          const n = value[key];
          const invalid = !Number.isFinite(n) || n < min || n > max || (!interval && !Number.isInteger(n));
          return (
            <label key={key}>
              <span>{label}
                <small id={`${idPrefix}-${key}`} className={invalid ? "lb-invalid" : undefined}>
                  {invalid ? (interval ? "Nhập từ 0,5 đến 300 giây." : "Nhập số nguyên từ 1 đến 20.") : note}
                </small>
              </span>
              <span className="lb-number">
                <input
                  className="form-input"
                  type="number"
                  aria-label={label}
                  aria-invalid={invalid}
                  aria-describedby={`${idPrefix}-${key}`}
                  required
                  min={min}
                  max={max}
                  step={interval ? "any" : 1}
                  value={Number.isFinite(n) ? n : ""}
                  onChange={(e) => onChange({ ...value, [key]: e.target.valueAsNumber })}
                />
                {unit}
              </span>
            </label>
          );
        })}
      </fieldset>
    </>
  );
}
