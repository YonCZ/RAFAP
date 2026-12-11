import { app, server, startHttpListener } from "./server/http.js";
import { startMcpServer } from "./server/mcp.js";

startHttpListener();
startMcpServer();

export { app, server };
