import { useEffect, useRef, useState } from "react";
import type { RealtimeMessage } from "./types";

interface Options {
  onMessage?: (message: RealtimeMessage) => void;
  enabled?: boolean;
}

function buildWebSocketUrl(): string {
  const explicitWs = import.meta.env.VITE_WS_BASE_URL;
  if (typeof explicitWs === "string" && explicitWs.trim()) {
    return `${explicitWs.trim().replace(/\/+$/, "")}/api/v1/ws`;
  }
  const explicitApi = import.meta.env.VITE_API_BASE_URL;
  if (typeof explicitApi === "string" && /^https?:\/\//i.test(explicitApi.trim())) {
    const wsBase = explicitApi
      .trim()
      .replace(/\/+$/, "")
      .replace(/\/api\/v1$/, "")
      .replace(/^http:/i, "ws:")
      .replace(/^https:/i, "wss:");
    return `${wsBase}/api/v1/ws`;
  }
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}/api/v1/ws`;
}

export function useWebSocket({ onMessage, enabled = true }: Options = {}) {
  const [connection, setConnection] = useState<{
    socket: WebSocket;
    latencyMs: number | null;
  } | null>(null);
  const onMessageRef = useRef(onMessage);

  useEffect(() => {
    onMessageRef.current = onMessage;
  }, [onMessage]);

  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let socket: WebSocket | null = null;
    let retry: number | undefined;
    let ping: number | undefined;
    let started: number | null = null;
    function connect() {
      if (disposed) return;
      const current = new WebSocket(buildWebSocketUrl());
      socket = current;
      current.onopen = () => {
        if (disposed) return;
        started = null;
        setConnection({ socket: current, latencyMs: null });
        ping = window.setInterval(() => {
          if (current.readyState === WebSocket.OPEN) {
            if (started !== null) {
              if (performance.now() - started >= 20000) {
                setConnection(null);
                current.close();
              }
              return;
            }
            started = performance.now();
            current.send(JSON.stringify({ event: "ping" }));
          }
        }, 8000);
      };
      current.onmessage = (event) => {
        if (disposed) return;
        try {
          const message = JSON.parse(event.data) as RealtimeMessage;
          if (
            !message ||
            typeof message.event !== "string" ||
            !message.data ||
            typeof message.data !== "object"
          )
            return;
          if (message.event === "pong") {
            if (started !== null) {
              const latencyMs = Math.round(performance.now() - started);
              setConnection({ socket: current, latencyMs });
              started = null;
            }
            return;
          }
          onMessageRef.current?.(message);
        } catch {
          /* Ignore malformed frames; keep the connection alive. */
        }
      };
      current.onclose = () => {
        if (disposed) return;
        setConnection(null);
        window.clearInterval(ping);
        retry = window.setTimeout(connect, 3000);
      };
      current.onerror = () => current.close();
    }
    connect();
    return () => {
      disposed = true;
      window.clearTimeout(retry);
      window.clearInterval(ping);
      socket?.close();
    };
  }, [enabled]);

  const isConnected =
    enabled && connection?.socket.readyState === WebSocket.OPEN;
  return {
    isConnected,
    latencyMs: isConnected ? (connection?.latencyMs ?? null) : null,
  };
}
