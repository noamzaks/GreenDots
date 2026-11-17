import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { Resvg } from "@resvg/resvg-js"

mkdirSync("dist", { recursive: true })
const png = new Resvg(readFileSync("media/logo.svg"), { fitTo: { mode: "width", value: 256 } }).render().asPng()
writeFileSync("dist/icon.png", png)
