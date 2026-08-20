/**
 * E5 bridge ESLint flat config（E5.3 P2-3：e5-bridge 独立质量门）。
 *
 * 背景：apps/desktop `lint` 只覆盖 src/ electron/，共享 eslint 配置的 JS 块仅配
 * node globals + ESM sourceType，无法覆盖 e5-bridge 的 MV3 扩展（browser globals：
 * chrome/importScripts/window）与 CommonJS 脚本。本配置为 e5-bridge 单独建立：
 *  - extension/：browser globals + chrome + importScripts（MV3 SW / popup）
 *  - extension/shared/：UMD 双兼容（browser + node 混合 globals）
 *  - mcp-server/ scripts/ test-site/ native-host/：node globals（CommonJS）
 * 零新增外部依赖：eslint 复用仓库根 node_modules（npm run 自动向上解析 .bin）。
 */
import js from '@eslint/js';
import globals from 'globals';

export default [
  {
    ignores: [
      '**/node_modules/**',
      '**/evidence/**',
      '**/.e2e-profile-*/**',
      '**/.secreg-profile-*/**',
      '**/.diag-profile-*/**',
      '**/.diag2-profile-*/**',
      '**/.diag-e54-*/**',
      '**/.diag2-e54-*/**',
      '**/.dbg-tab-profile-*/**',
      '**/.flake-profile-*/**',
      '**/*.log',
      'native-host/native-host.exe',
      'native-host/host-manifest.generated.json',
    ],
  },
  js.configs.recommended,
  {
    // 与仓库共享配置对齐的惯例性豁免（shared TS 块同样 no-unused-vars: off）：
    //  - no-unused-vars：防御式 catch (e) {} / 参数占位是既有惯用法
    //  - no-redeclare：CommonJS 惯用 `const crypto = require('node:crypto')`
    //    与 globals.node 内置 crypto 冲突（TS/ESM 无此问题）
    //  - no-empty：allowEmptyCatch（catch 空块=忽略失败路径的既有写法）
    //  - no-useless-escape：warn 不阻断——dom-snapshot CSS 字符集安全正则
    //    及 powershell 命令串中的转义属安全敏感/惯用写法，不改语义
    rules: {
      'no-unused-vars': 'off',
      'no-redeclare': 'off',
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-useless-escape': 'warn',
    },
  },
  {
    // MV3 扩展：background SW + popup（browser globals；chrome API 只读）
    files: ['extension/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'script',
      globals: {
        ...globals.browser,
        chrome: 'readonly',
        importScripts: 'readonly',
      },
    },
  },
  {
    // shared/ 为 UMD 双兼容模块（Node require / 浏览器 importScripts 共用）→ 混合 globals
    files: ['extension/shared/**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'script',
      globals: {
        ...globals.browser,
        ...globals.node,
      },
    },
  },
  {
    // 其余均为 Node/CommonJS（MCP server / scripts / test-site / native-host）
    files: ['mcp-server/**/*.js', 'scripts/**/*.js', 'test-site/**/*.js', 'native-host/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'script',
      globals: {
        ...globals.node,
      },
    },
  },
];
