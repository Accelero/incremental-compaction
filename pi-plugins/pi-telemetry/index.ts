import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerTelemetry } from "./src/adapter.ts";

export default function piTelemetry(pi: ExtensionAPI) {
  pi.registerFlag("pi-telemetry", {
    description: "Emit metadata-only Pi telemetry on the shared event bus",
    type: "boolean", default: true,
  });
  registerTelemetry(pi, { enabled: () => pi.getFlag("pi-telemetry") !== false,
    recordContents: process.env.PI_TELEMETRY_RECORD_CONTENTS === "1",
    exportContents: process.env.PI_TELEMETRY_EXPORT_CONTENTS === "1" });
}
