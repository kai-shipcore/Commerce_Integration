import { createServer } from "vite";
import { resolve } from "node:path";

const mockModules: Record<string, string> = {
  "next/navigation": `const router={push(){},replace(){},refresh(){}}; const params=new URLSearchParams(window.location.search); export const useRouter=()=>router; export const useSearchParams=()=>params;`,
  "next/dynamic": `import {lazy,createElement,Suspense} from 'react'; export default function dynamic(load){ const Component=lazy(()=>load().then(defaultExport=>({default:defaultExport}))); return props=>createElement(Suspense,{fallback:null},createElement(Component,props)); }`,
  "@/lib/hooks/use-permissions": `const can=()=>true; export const usePermissions=()=>({can,ready:true});`,
};
export async function startPlanningDashboardFixture(port = 0) {
  const server = await createServer({
    configFile: false,
    resolve: { alias: [
      ...Object.keys(mockModules).map((find) => ({ find, replacement: `/@fixture/${find}` })),
      { find: "@", replacement: resolve("src") },
    ] },
    define: { "process.env.NEXT_PUBLIC_BASE_PATH": '""', "process.env.NODE_ENV": '"development"' },
    server: { host: "127.0.0.1", port, strictPort: true },
    plugins: [{ name: "dashboard-fixture", resolveId(id) { if (id.startsWith("/@fixture/")) return id; }, load(id) { return mockModules[id.replace("/@fixture/", "")]; }, configureServer(app) {
      app.middlewares.use("/dashboard-fixture", async (_req, res) => {
        res.setHeader("Content-Type", "text/html");
        res.end(await app.transformIndexHtml("/dashboard-fixture", '<!doctype html><html><body><div id="root"></div><script type="module" src="/e2e/fixtures/planning-dashboard.tsx"></script></body></html>'));
      });
    } }],
  });
  await server.listen();
  return server;
}
