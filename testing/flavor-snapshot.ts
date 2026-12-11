import { makeApp, walkTo } from "./helpers.ts"
const [cols, rows] = process.argv.slice(2).map(Number)
const { app } = makeApp(cols, rows)
walkTo(app, 5)
app.press("down")
console.log(app.screen().join("\n"))
