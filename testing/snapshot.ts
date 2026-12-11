import { makeApp, walkTo } from "./helpers.ts"
const [cols, rows, target] = process.argv.slice(2).map(Number)
const { app } = makeApp(cols, rows)
walkTo(app, target)
console.log(app.screen().join("\n"))
