console.log("[Stereoids] Loading renderer process loader");

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("stereoids", {
    version: "0.1.0",
    test: () => ipcRenderer.invoke("stereoids:test"),
});
