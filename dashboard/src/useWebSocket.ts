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
    let deadline: number | undefined;
    let started: number | null = null;

    function disconnect() {
      const current = socket;
      socket = null;
      window.clearTimeout(retry);
      window.clearTimeout(deadline);
      window.clearInterval(ping);
      started = null;
      if (current) current.close();
      if (!disposed) setConnection(null);
    }
    function retryLater() {
      disconnect();
      if (!disposed && navigator.onLine !== false) retry = window.setTimeout(connect, 3000);
    }
    function probe() {
      if (!socket || socket.readyState !== WebSocket.OPEN || started !== null) return;
      started = performance.now();
      deadline = window.setTimeout(retryLater, 10000);
      socket.send(JSON.stringify({ event: "ping" }));
    }
    function connect() {
      if (disposed || socket) return;
      window.clearTimeout(retry);
      const current = new WebSocket(buildWebSocketUrl());
      socket = current;
      deadline = window.setTimeout(retryLater, 10000);
      current.onopen = () => {
        if (current !== socket) return;
        window.clearTimeout(deadline);
        setConnection({ socket: current, latencyMs: null });
        ping = window.setInterval(probe, 5000);
      };
      current.onmessage = (event) => {
        if (current !== socket) return;
        let message: RealtimeMessage;
        try {
          message = JSON.parse(event.data);
        } catch {
          return;
        }
        if (typeof message?.event !== "string" || !message.data || typeof message.data !== "object") return;
        if (message.event === "pong") {
          if (started !== null) {
            window.clearTimeout(deadline);
            setConnection({ socket: current, latencyMs: Math.round(performance.now() - started) });
            started = null;
          }
          return;
        }
        onMessageRef.current?.(message);
      };
      current.onclose = current.onerror = () => {
        if (current === socket) retryLater();
      };
    }
    function resume() {
      if (document.hidden) return;
      if (!socket) connect();
      else if (started !== null && performance.now() - started >= 10000) {
        disconnect();
        connect();
      } else probe();
    }
    window.addEventListener("offline", disconnect);
    window.addEventListener("online", resume);
    document.addEventListener("visibilitychange", resume);
    connect();
    return () => {
      disposed = true;
      window.removeEventListener("offline", disconnect);
      window.removeEventListener("online", resume);
      document.removeEventListener("visibilitychange", resume);
      disconnect();
    };
  }, [enabled]);

  const isConnected =
    enabled && connection?.socket.readyState === WebSocket.OPEN;
  return {
    isConnected,
    latencyMs: isConnected ? (connection?.latencyMs ?? null) : null,
  };
}
