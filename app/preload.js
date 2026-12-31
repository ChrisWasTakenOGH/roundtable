const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("rt", {
  settings: () => ipcRenderer.invoke("settings:get"),
  setSettings: (patch) => ipcRenderer.invoke("settings:set", patch),
  theme: () => ipcRenderer.invoke("theme:get"),
  themes: () => ipcRenderer.invoke("themes:list"),
  pair: (server, code) => ipcRenderer.invoke("pair", { server, code }),
  unpair: () => ipcRenderer.invoke("unpair"),
  api: (method, path, body) => ipcRenderer.invoke("api", { method, path, body }),
  ask: (id, body) => ipcRenderer.invoke("ask", { id, body }),
  onAsk: (f) => ipcRenderer.on("ask:event", (_e, m) => f(m)),
  open: (url) => ipcRenderer.invoke("open", url),
  useThisComputer: (share) => ipcRenderer.invoke("local:use", { share }),
  localState: () => ipcRenderer.invoke("local:state"),
});
