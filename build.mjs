import * as esbuild from "esbuild";
import fs from "fs";
import crypto from "crypto";

const out = process.argv[2] || ".";
fs.mkdirSync(out, { recursive: true });

const r = await esbuild.build({
  entryPoints: ["src/app.jsx"],
  bundle: true,
  minify: true,
  write: false,
  format: "iife",
  target: ["safari13", "chrome80", "firefox78"],
  define: { "process.env.NODE_ENV": '"production"' },
  legalComments: "none",
});
const js = r.outputFiles[0].text.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\!--");

const font = (pkg, file, family, weight) => {
  const b64 = fs.readFileSync(`node_modules/@fontsource/${pkg}/files/${file}`).toString("base64");
  return `@font-face{font-family:'${family}';font-style:normal;font-weight:${weight};font-display:swap;src:url(data:font/woff2;base64,${b64}) format('woff2')}`;
};
const fonts = [
  font("luckiest-guy", "luckiest-guy-latin-400-normal.woff2", "Luckiest Guy", 400),
  font("nunito", "nunito-latin-700-normal.woff2", "Nunito", 700),
  font("nunito", "nunito-latin-800-normal.woff2", "Nunito", 800),
  font("nunito", "nunito-latin-900-normal.woff2", "Nunito", 900),
].join("\n");

const html = fs.readFileSync("src/index.template.html", "utf8")
  .replace("/*FONTS*/", () => fonts)
  .replace("/*BUNDLE*/", () => js);
fs.writeFileSync(`${out}/index.html`, html);

const version = crypto.createHash("sha256").update(html).digest("hex").slice(0, 10);
fs.writeFileSync(`${out}/sw.js`, fs.readFileSync("src/sw.js", "utf8").replace("__VERSION__", version));
fs.copyFileSync("src/manifest.webmanifest", `${out}/manifest.webmanifest`);

console.log(`index.html ${(html.length / 1024).toFixed(0)} KB, js ${(js.length / 1024).toFixed(0)} KB, sw cache ${version}`);
