import { useRef, useEffect, useState, type RefObject } from "react";
import { Search, Menu, Moon, Sun } from "lucide-react";

interface HeaderProps {
  projectName?: string;
  hideSearch?: boolean;
  page?: string;
  expanded?: boolean;
  onMenu?: () => void;
  menuButton?: RefObject<HTMLButtonElement | null>;
  selectedProject?: string | null;
  searchQuery: string;
  onSearchChange: (query: string) => void;
  onSearchSubmit?: () => void;
  isConnected: boolean;
  latencyMs: number | null;
}

export function Header({menuButton, ...props}: HeaderProps) {
  const [dark, setDark] = useState(() => typeof document !== "undefined" && document.documentElement.dataset.theme === "dark");
  const label = dark ? "Giao diện sáng" : "Giao diện tối";
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (
        event.key === "/" &&
        !["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName) &&
        !target.isContentEditable
      ) {
        event.preventDefault();
        (searchRef.current ?? document.querySelector<HTMLInputElement>("#journal-search, #ops-search"))?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <header className="topbar">
      <button ref={menuButton} className="tool menu-open" aria-label="Mở điều hướng" aria-controls="navigation" aria-expanded={props.expanded} onClick={props.onMenu}><Menu size={19}/></button>
      {props.page && <div className="crumb">{props.projectName && <><span>{props.projectName}</span><i>/</i></>}{props.page}</div>}
      {!props.hideSearch && <div className="global-search">
        <Search size={16} />
        <input
          ref={searchRef}
          aria-label={props.selectedProject ? "Tìm máy chủ" : "Tìm dự án"}
          aria-description={
            props.selectedProject
              ? "Tìm tên máy chủ hoặc IP. Nhấn Enter để mở danh sách kết quả."
              : "Tìm kiếm dự án theo tên hoặc mô tả."
          }
          placeholder={
            props.selectedProject
              ? "Tìm tên máy chủ hoặc địa chỉ IP…"
              : "Tìm kiếm dự án…"
          }
          value={props.searchQuery}
          onChange={(e) => props.onSearchChange(e.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && props.selectedProject) {
              props.onSearchSubmit?.();
            }
          }}
        />
        <kbd>/</kbd>
      </div>}

      {props.selectedProject && (
        <div className="topbar-actions">
          <span
            className={`connection-state ${
              props.isConnected ? "connected" : "reconnecting"
            }`}
            role="status"
            aria-label={props.isConnected ? "Đã kết nối Controller" : "Đang kết nối lại"}
            title={props.isConnected && props.latencyMs !== null ? `Độ trễ tới Controller · ${props.latencyMs} ms` : undefined}
          >
            <i aria-hidden="true" />
            <span>
              {props.isConnected ? "Đã kết nối Controller" : "Đang kết nối lại"}
            </span>
          </span>
        </div>
      )}
      <button className="tool framed" aria-label={label} title={label} onClick={() => {
        const theme = dark ? "light" : "dark";
        document.documentElement.dataset.theme = theme;
        setDark(!dark);
        try { localStorage.setItem("sentinelx-theme", theme); } catch { /* Session only */ }
      }}>{dark ? <Sun size={17}/> : <Moon size={17}/>}</button>
    </header>
  );
}
