console.log("[Stereoids] Loading main process loader");

const { ipcMain } = require("electron");

ipcMain.handle("stereoids:test", () => {
    console.log("test received!");
    return "hi test";
});
