import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const distDir = path.resolve(__dirname, '../dist');

function verifyPage(fileName) {
  const htmlPath = path.join(distDir, fileName);
  if (!fs.existsSync(htmlPath)) {
    console.error(`[verify-dist] 错误: dist/${fileName} 不存在`);
    process.exit(1);
  }

  const html = fs.readFileSync(htmlPath, 'utf-8');
  // 匹配入口脚本与 modulepreload 引用的公共/共享 chunk
  const jsMatches = [
    ...html.matchAll(/src=["'](?:\.\/)?([^"']+\.js)["']/g),
    ...html.matchAll(/href=["'](?:\.\/)?([^"']+\.js)["']/g),
  ];
  const cssMatches = [...html.matchAll(/href=["'](?:\.\/)?([^"']+\.css)["']/g)];

  if (jsMatches.length === 0) {
    console.error(`[verify-dist] 错误: ${fileName} 中未找到 JS bundle chunk 引用`);
    process.exit(1);
  }
  if (cssMatches.length === 0) {
    console.error(`[verify-dist] 错误: ${fileName} 中未找到 CSS bundle chunk 引用`);
    process.exit(1);
  }

  const jsFiles = [];
  const rawJsChunks = [...new Set(jsMatches.map((m) => m[1]))];
  for (const chunkRel of rawJsChunks) {
    const chunkFile = path.join(distDir, chunkRel);
    if (!fs.existsSync(chunkFile) || fs.statSync(chunkFile).size === 0) {
      console.error(`[verify-dist] 错误: ${fileName} 引用的 JS bundle 文件不存在或为空: ${chunkFile}`);
      process.exit(1);
    }
    jsFiles.push(chunkRel);

    // 追踪 chunk 内部静态导入的其他 chunk 依赖
    try {
      const code = fs.readFileSync(chunkFile, 'utf-8');
      const importMatches = [...code.matchAll(/(?:from|import)\s*\(?['"](?:\.\/)?([^'"]+\.js)['"]/g)];
      for (const impMatch of importMatches) {
        const impRel = path.join(path.dirname(chunkRel), impMatch[1]).replace(/\\/g, '/');
        const impFile = path.join(distDir, impRel);
        if (!fs.existsSync(impFile) || fs.statSync(impFile).size === 0) {
          console.error(`[verify-dist] 错误: ${chunkRel} 导入的依赖 chunk 缺失或为空: ${impFile}`);
          process.exit(1);
        }
        if (!jsFiles.includes(impRel)) {
          jsFiles.push(impRel);
        }
      }
    } catch {
      // 忽略读取解析异常
    }
  }

  const cssFiles = [];
  for (const match of cssMatches) {
    const chunkRel = match[1];
    const chunkFile = path.join(distDir, chunkRel);
    if (!fs.existsSync(chunkFile) || fs.statSync(chunkFile).size === 0) {
      console.error(`[verify-dist] 错误: ${fileName} 引用的 CSS bundle 文件不存在或为空: ${chunkFile}`);
      process.exit(1);
    }
    cssFiles.push(chunkRel);
  }

  return { js: [...new Set(jsFiles)], css: [...new Set(cssFiles)] };
}

function verifyDist() {
  // 确保旧 dist 中绝无残留 verify 页面及专属产物进入最终程序集
  const legacyVerifyHtml = path.join(distDir, 'verify.html');
  if (fs.existsSync(legacyVerifyHtml)) {
    console.error(`[verify-dist] 错误: dist 中检测到已废弃的验证台残留文件: verify.html`);
    process.exit(1);
  }
  const assetsDir = path.join(distDir, 'assets');
  if (fs.existsSync(assetsDir)) {
    const staleVerifyChunks = fs.readdirSync(assetsDir).filter((fn) => fn.startsWith('verify-'));
    if (staleVerifyChunks.length > 0) {
      console.error(`[verify-dist] 错误: dist/assets 中检测到已废弃的验证台产物残留: ${staleVerifyChunks.join(', ')}`);
      process.exit(1);
    }
  }

  const indexResult = verifyPage('index.html');

  const licenseFile = path.join(distDir, 'arc', 'LICENSE');
  if (!fs.existsSync(licenseFile)) {
    console.error(`[verify-dist] 错误: dist/arc/LICENSE 不存在`);
    process.exit(1);
  }

  const licenseContent = fs.readFileSync(licenseFile, 'utf-8');
  if (!licenseContent.includes('MIT License') || !licenseContent.includes('Elia Kuratli')) {
    console.error(`[verify-dist] 错误: dist/arc/LICENSE 未包含有效的 Arc MIT 许可证文本`);
    process.exit(1);
  }

  const fontFile = path.join(distDir, 'MiSansVF.subset.woff2');
  if (!fs.existsSync(fontFile) || fs.statSync(fontFile).size < 1000000) {
    console.error(`[verify-dist] 错误: dist/MiSansVF.subset.woff2 缺失或大小异常`);
    process.exit(1);
  }

  console.log(`[verify-dist] 前端正式产物完整性校验通过:`);
  console.log(`  - index.html:  JS=[${indexResult.js.join(', ')}], CSS=[${indexResult.css.join(', ')}]`);
  console.log(`  - assets:      LICENSE=OK, FONT=OK (${Math.round(fs.statSync(fontFile).size / 1024 / 1024)} MB)`);
  console.log(`  - hygiene:     无旧版 verify 残留产物`);
}

verifyDist();
