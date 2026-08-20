# -*- coding: utf-8 -*-
"""Bosimao customer-facing MCP connector center.

Goes beyond the stock Hermes catalog (which ships designer/dev tools:
blender/figma/linear/n8n/unreal) by providing a customer-practical template
library (filesystem / fetch / git / memory / sequential-thinking / sqlite /
custom stdio / custom http) plus direct add/edit/enable/remove/test from the
Bosimao settings surface.

Reuses Hermes security validation (validate_mcp_server_entry) and the
config.yaml ``mcp_servers`` structure, so nothing bypasses the existing
supply-chain / exfiltration guardrails.
"""
from __future__ import annotations

import os
import urllib.error
import urllib.request
from typing import Any

#: Customer-practical MCP templates. Each entry renders into the Hermes
#: ``mcp_servers.<name>`` shape: {command, args, env?, url?, enabled}.
#: ``args_template`` placeholders like ${DIR} are filled from ``fields``.
MCP_TEMPLATES: dict[str, dict[str, Any]] = {
    # ---------- T1 本地工具（无需账号，装了就能用） ----------
    "filesystem": {
        "label": "本地文件",
        "description": "让员工读写您指定文件夹的文件（报表、资料等）",
        "category": "本地工具",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "@modelcontextprotocol/server-filesystem", "${DIR}"],
        "fields": [{"key": "DIR", "label": "文件夹路径（如 D:/data）", "secret": False}],
    },
    "memory": {
        "label": "知识记忆",
        "description": "员工共享的知识图谱记忆（跨会话记住关系）",
        "category": "本地工具",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "@modelcontextprotocol/server-memory"],
        "fields": [],
    },
    "sequential-thinking": {
        "label": "深度思考",
        "description": "给员工一个分步推理工具（复杂分析更稳）",
        "category": "本地工具",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "@modelcontextprotocol/server-sequential-thinking"],
        "fields": [],
    },
    "everything": {
        "label": "全功能测试（Everything）",
        "description": "MCP 全功能参考服务器（资源/提示/工具，适合排查）",
        "category": "本地工具",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "@modelcontextprotocol/server-everything"],
        "fields": [],
    },
    "playwright": {
        "label": "浏览器自动化（Playwright）",
        "description": "让员工打开网页、点击、填表、截图（自动化网页操作）",
        "category": "本地工具",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "@playwright/mcp"],
        "fields": [],
    },
    "puppeteer": {
        "label": "浏览器自动化（Puppeteer）",
        "description": "让员工控制浏览器抓取/操作网页（备选方案）",
        "category": "本地工具",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "@modelcontextprotocol/server-puppeteer"],
        "fields": [],
    },
    "custom-stdio": {
        "label": "自定义（命令行）",
        "description": "任意 MCP 服务器（如公司内部 MCP），填启动命令",
        "category": "本地工具",
        "transport": "stdio",
        "command": "${CMD}",
        "args_template": ["${ARGS}"],
        "fields": [
            {"key": "CMD", "label": "命令（如 npx / python）", "secret": False},
            {"key": "ARGS", "label": "参数（空格分隔）", "secret": False},
        ],
    },
    "custom-http": {
        "label": "自定义（HTTP）",
        "description": "远程 MCP 服务地址（https://.../mcp）",
        "category": "本地工具",
        "transport": "http",
        "url_template": "${URL}",
        "fields": [
            {"key": "URL", "label": "MCP 服务地址", "secret": False},
            {"key": "BEARER", "label": "Bearer Token（可选）", "secret": True},
        ],
    },
    # ---------- T2 网页搜索 ----------
    "brave-search": {
        "label": "网页搜索（Brave）",
        "description": "让员工实时搜索网页（需 Brave API Key，免费额度）",
        "category": "网页搜索",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "@brave/brave-search-mcp-server"],
        "env_template": {"BRAVE_API_KEY": "${BRAVE_API_KEY}"},
        "fields": [{"key": "BRAVE_API_KEY", "label": "Brave API Key（api.search.brave.com 申请）", "secret": True,
        "hintUrl": "https://api.search.brave.com/app/keys"}],
    },
    "duckduckgo": {
        "label": "网页搜索（DuckDuckGo）",
        "description": "免费网页搜索，无需 Key",
        "category": "网页搜索",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "duckduckgo-mcp-server"],
        "fields": [],
    },
    "exa": {
        "label": "语义搜索（Exa）",
        "description": "让员工做语义/相似内容搜索（需 Exa API Key）",
        "category": "网页搜索",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "exa-mcp-server"],
        "env_template": {"EXA_API_KEY": "${EXA_API_KEY}"},
        "fields": [{"key": "EXA_API_KEY", "label": "Exa API Key（exa.ai 申请）", "secret": True,
        "hintUrl": "https://exa.ai/dashboard/keys"}],
    },
    # ---------- T2 办公协作 ----------
    "github": {
        "label": "GitHub",
        "description": "让员工读写仓库、Issue、PR（需 GitHub Token）",
        "category": "办公协作",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "@modelcontextprotocol/server-github"],
        "env_template": {"GITHUB_PERSONAL_ACCESS_TOKEN": "${GITHUB_PERSONAL_ACCESS_TOKEN}"},
        "fields": [{"key": "GITHUB_PERSONAL_ACCESS_TOKEN", "label": "GitHub Personal Access Token（github.com/settings/tokens）", "secret": True,
        "hintUrl": "https://github.com/settings/tokens"}],
    },
    "slack": {
        "label": "Slack",
        "description": "让员工读发 Slack 消息（需 Bot Token + Team ID）",
        "category": "办公协作",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "@modelcontextprotocol/server-slack"],
        "env_template": {"SLACK_BOT_TOKEN": "${SLACK_BOT_TOKEN}", "SLACK_TEAM_ID": "${SLACK_TEAM_ID}"},
        "fields": [
            {"key": "SLACK_BOT_TOKEN", "label": "Slack Bot Token（xoxb-...）", "secret": True,
        "hintUrl": "https://api.slack.com/apps"},
            {"key": "SLACK_TEAM_ID", "label": "Slack Team ID（T...）", "secret": False},
        ],
    },
    "linear": {
        "label": "Linear",
        "description": "让员工管理 Linear 项目/Issue（需 API Key）",
        "category": "办公协作",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "mcp-linear"],
        "env_template": {"LINEAR_API_KEY": "${LINEAR_API_KEY}"},
        "fields": [{"key": "LINEAR_API_KEY", "label": "Linear API Key（linear.app/settings/api）", "secret": True,
        "hintUrl": "https://linear.app/settings/api"}],
    },
    "jira": {
        "label": "Jira / Confluence",
        "description": "让员工查建 Jira 工单、读 Confluence（需站点+邮箱+Token）",
        "category": "办公协作",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "mcp-atlassian"],
        "env_template": {"JIRA_URL": "${JIRA_URL}", "JIRA_EMAIL": "${JIRA_EMAIL}", "JIRA_API_TOKEN": "${JIRA_API_TOKEN}"},
        "fields": [
            {"key": "JIRA_URL", "label": "Atlassian 站点地址（https://xxx.atlassian.net）", "secret": False},
            {"key": "JIRA_EMAIL", "label": "账号邮箱", "secret": False},
            {"key": "JIRA_API_TOKEN", "label": "API Token（id.atlassian.com/manage-profile/security）", "secret": True,
        "hintUrl": "https://id.atlassian.com/manage-profile/security/api-tokens"},
        ],
    },
    "todoist": {
        "label": "Todoist",
        "description": "让员工管理 Todoist 待办（需 API Token）",
        "category": "办公协作",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "mcp-todoist"],
        "env_template": {"TODOIST_API_TOKEN": "${TODOIST_API_TOKEN}"},
        "fields": [{"key": "TODOIST_API_TOKEN", "label": "Todoist API Token（todoist.com/app/settings/integrations）", "secret": True,
        "hintUrl": "https://todoist.com/app/settings/integrations"}],
    },
    "clickup": {
        "label": "ClickUp",
        "description": "让员工管理 ClickUp 任务/项目（需 API Token）",
        "category": "办公协作",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "mcp-clickup"],
        "env_template": {"CLICKUP_API_TOKEN": "${CLICKUP_API_TOKEN}"},
        "fields": [{"key": "CLICKUP_API_TOKEN", "label": "ClickUp API Token（app.clickup.com/settings/tokens）", "secret": True,
        "hintUrl": "https://app.clickup.com/settings/tokens"}],
    },
    # ---------- T2 数据存储 ----------
    "postgres": {
        "label": "PostgreSQL 数据库",
        "description": "让员工查询 PostgreSQL（填连接串）",
        "category": "数据存储",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "@modelcontextprotocol/server-postgres", "${DSN}"],
        "fields": [{"key": "DSN", "label": "连接串（postgresql://用户:密码@主机:端口/库）", "secret": True}],
    },
    "redis": {
        "label": "Redis 缓存",
        "description": "让员工读写 Redis（填连接串）",
        "category": "数据存储",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "@modelcontextprotocol/server-redis", "${URL}"],
        "fields": [{"key": "URL", "label": "连接串（redis://主机:端口）", "secret": True}],
    },
    "airtable": {
        "label": "Airtable",
        "description": "让员工读写 Airtable 表格（需 Personal Access Token）",
        "category": "数据存储",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "airtable-mcp-server"],
        "env_template": {"AIRTABLE_API_TOKEN": "${AIRTABLE_API_TOKEN}"},
        "fields": [{"key": "AIRTABLE_API_TOKEN", "label": "Airtable PAT（airtable.com/create/tokens）", "secret": True,
        "hintUrl": "https://airtable.com/create/tokens"}],
    },
    # ---------- T2 开发运维 ----------
    "docker": {
        "label": "Docker 容器",
        "description": "让员工管理本地 Docker 容器/镜像（需本机 Docker）",
        "category": "开发运维",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "docker-mcp-server"],
        "fields": [],
    },
    "kubernetes": {
        "label": "Kubernetes 集群",
        "description": "让员工查询管理 K8s 集群（用本机 kubeconfig）",
        "category": "开发运维",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "mcp-server-kubernetes"],
        "fields": [],
    },
    "cloudflare": {
        "label": "Cloudflare",
        "description": "让员工管理 Workers/域名/资源（需 API Token）",
        "category": "开发运维",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "mcp-server-cloudflare"],
        "env_template": {"CLOUDFLARE_API_TOKEN": "${CLOUDFLARE_API_TOKEN}", "CLOUDFLARE_ACCOUNT_ID": "${CLOUDFLARE_ACCOUNT_ID}"},
        "fields": [
            {"key": "CLOUDFLARE_API_TOKEN", "label": "Cloudflare API Token（dash.cloudflare.com/profile/api-tokens）", "secret": True,
        "hintUrl": "https://dash.cloudflare.com/profile/api-tokens"},
            {"key": "CLOUDFLARE_ACCOUNT_ID", "label": "Account ID（可选）", "secret": False},
        ],
    },
    "aws": {
        "label": "AWS 云服务",
        "description": "让员工查询 AWS 知识库/资源（需 AWS 凭据）",
        "category": "开发运维",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "aws-mcp-server"],
        "env_template": {"AWS_ACCESS_KEY_ID": "${AWS_ACCESS_KEY_ID}", "AWS_SECRET_ACCESS_KEY": "${AWS_SECRET_ACCESS_KEY}", "AWS_REGION": "${AWS_REGION}"},
        "fields": [
            {"key": "AWS_ACCESS_KEY_ID", "label": "AWS Access Key ID", "secret": True,
        "hintUrl": "https://console.aws.amazon.com/iam/home#/security_credentials"},
            {"key": "AWS_SECRET_ACCESS_KEY", "label": "AWS Secret Access Key", "secret": True,
        "hintUrl": "https://console.aws.amazon.com/iam/home#/security_credentials"},
            {"key": "AWS_REGION", "label": "Region（如 us-east-1）", "secret": False},
        ],
    },
    # ---------- T2 电商财务 ----------
    "stripe": {
        "label": "Stripe 支付",
        "description": "让员工查 Stripe 账单/客户/订阅（需 Secret Key）",
        "category": "电商财务",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "stripe-mcp-server"],
        "env_template": {"STRIPE_API_KEY": "${STRIPE_API_KEY}"},
        "fields": [{"key": "STRIPE_API_KEY", "label": "Stripe Secret Key（sk_live...）", "secret": True,
        "hintUrl": "https://dashboard.stripe.com/apikeys"}],
    },
    "shopify": {
        "label": "Shopify 店铺",
        "description": "让员工查 Shopify 商品/订单（需 Admin Token）",
        "category": "电商财务",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "shopify-mcp-server", "--store", "${STORE}"],
        "env_template": {"SHOPIFY_ACCESS_TOKEN": "${SHOPIFY_ACCESS_TOKEN}"},
        "fields": [
            {"key": "STORE", "label": "店铺域名（your-store.myshopify.com）", "secret": False},
            {"key": "SHOPIFY_ACCESS_TOKEN", "label": "Admin API Access Token（shop 后台 Apps 创建）", "secret": True,
        "hintUrl": "https://admin.shopify.com/"},
        ],
    },
    "paypal": {
        "label": "PayPal",
        "description": "让员工查 PayPal 交易/发票（需 Client ID/Secret）",
        "category": "电商财务",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "mcp-paypal"],
        "env_template": {"PAYPAL_CLIENT_ID": "${PAYPAL_CLIENT_ID}", "PAYPAL_CLIENT_SECRET": "${PAYPAL_CLIENT_SECRET}"},
        "fields": [
            {"key": "PAYPAL_CLIENT_ID", "label": "PayPal Client ID", "secret": True,
        "hintUrl": "https://developer.paypal.com/dashboard/applications"},
            {"key": "PAYPAL_CLIENT_SECRET", "label": "PayPal Client Secret", "secret": True,
        "hintUrl": "https://developer.paypal.com/dashboard/applications"},
        ],
    },
    # ---------- T2 监控客服 ----------
    "sentry": {
        "label": "Sentry 错误监控",
        "description": "让员工查 Sentry 错误/分析原因（需 Auth Token）",
        "category": "监控客服",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "sentry-mcp-server"],
        "env_template": {"SENTRY_AUTH_TOKEN": "${SENTRY_AUTH_TOKEN}", "SENTRY_ORG": "${SENTRY_ORG}", "SENTRY_PROJECT": "${SENTRY_PROJECT}"},
        "fields": [
            {"key": "SENTRY_AUTH_TOKEN", "label": "Sentry Auth Token（sentry.io/settings/auth-tokens）", "secret": True,
        "hintUrl": "https://sentry.io/settings/account/api/auth-tokens/"},
            {"key": "SENTRY_ORG", "label": "组织名", "secret": False},
            {"key": "SENTRY_PROJECT", "label": "项目名", "secret": False},
        ],
    },
    "hubspot": {
        "label": "HubSpot",
        "description": "让员工搜 HubSpot 客户/营销数据（需 Private App Token）",
        "category": "监控客服",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "hubspot-mcp-server"],
        "env_template": {"HUBSPOT_ACCESS_TOKEN": "${HUBSPOT_ACCESS_TOKEN}"},
        "fields": [{"key": "HUBSPOT_ACCESS_TOKEN", "label": "HubSpot Private App Token（app.hubspot.com/private-apps）", "secret": True,
        "hintUrl": "https://app.hubspot.com/private-apps"}],
    },
    "figma": {
        "label": "Figma 设计",
        "description": "让员工读 Figma 设计稿/标注（需 PAT）",
        "category": "设计创意",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "figma-developer-mcp", "--figma-api-key=${FIGMA_API_KEY}"],
        "fields": [{"key": "FIGMA_API_KEY", "label": "Figma Personal Access Token（figma.com/account）", "secret": True,
        "hintUrl": "https://www.figma.com/settings"}],
    },
    # ---------- T2 批次2：版本控制 / 云 / 数据分析 ----------
    "gitlab": {
        "label": "GitLab",
        "description": "让员工读写 GitLab 仓库/Issue/MR（需 PAT）",
        "category": "办公协作",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "@modelcontextprotocol/server-gitlab"],
        "env_template": {"GITLAB_PERSONAL_ACCESS_TOKEN": "${GITLAB_PERSONAL_ACCESS_TOKEN}"},
        "fields": [{"key": "GITLAB_PERSONAL_ACCESS_TOKEN", "label": "GitLab PAT（gitlab.com/-/profile/personal_access_tokens）", "secret": True,
        "hintUrl": "https://gitlab.com/-/profile/personal_access_tokens"}],
    },
    "google-maps": {
        "label": "Google 地图",
        "description": "让员工查地点/路线/地理编码（需 Google Maps API Key）",
        "category": "网页搜索",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "@modelcontextprotocol/server-google-maps"],
        "env_template": {"GOOGLE_MAPS_API_KEY": "${GOOGLE_MAPS_API_KEY}"},
        "fields": [{"key": "GOOGLE_MAPS_API_KEY", "label": "Google Maps API Key（console.cloud.google.com）", "secret": True,
        "hintUrl": "https://console.cloud.google.com/google/maps-apis/credentials"}],
    },
    "azure": {
        "label": "Azure DevOps",
        "description": "让员工查 Azure DevOps 工单/流水线（需 PAT）",
        "category": "开发运维",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "azure-devops-mcp"],
        "env_template": {
            "AZURE_DEVOPS_PAT": "${AZURE_DEVOPS_PAT}",
            "AZURE_DEVOPS_ORG": "${AZURE_DEVOPS_ORG}",
            "AZURE_DEVOPS_PROJECT": "${AZURE_DEVOPS_PROJECT}",
        },
        "fields": [
            {"key": "AZURE_DEVOPS_PAT", "label": "Personal Access Token（dev.azure.com 生成）", "secret": True,
        "hintUrl": "https://dev.azure.com/"},
            {"key": "AZURE_DEVOPS_ORG", "label": "组织名", "secret": False},
            {"key": "AZURE_DEVOPS_PROJECT", "label": "项目名", "secret": False},
        ],
    },
    "gcp": {
        "label": "Google Cloud（GCP）",
        "description": "让员工查询 GCP 资源（需服务账号凭据）",
        "category": "开发运维",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "gcp-mcp-server"],
        "env_template": {"GCP_PROJECT_ID": "${GCP_PROJECT_ID}"},
        "fields": [
            {"key": "GCP_PROJECT_ID", "label": "GCP 项目 ID", "secret": False},
            {"key": "GOOGLE_APPLICATION_CREDENTIALS", "label": "服务账号 JSON 路径（可选，默认用 gcloud 登录）", "secret": True,
        "hintUrl": "https://console.cloud.google.com/apis/credentials"},
        ],
    },
    "metabase": {
        "label": "Metabase 分析",
        "description": "让员工查 Metabase 看板/数据（需站点+会话 Token）",
        "category": "数据存储",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "metabase-mcp-server"],
        "env_template": {"METABASE_URL": "${METABASE_URL}", "METABASE_SESSION_TOKEN": "${METABASE_SESSION_TOKEN}"},
        "fields": [
            {"key": "METABASE_URL", "label": "Metabase 地址（https://xxx.metabaseapp.com）", "secret": False},
            {"key": "METABASE_SESSION_TOKEN", "label": "会话 Token（Settings→Admin→Sessions 生成）", "secret": True,
        "hintUrl": "https://www.metabase.com/docs/latest/people-and-groups/session"},
        ],
    },
    "neon": {
        "label": "Neon（云 Postgres）",
        "description": "让员工管理 Neon Postgres 项目（需 API Key）",
        "category": "数据存储",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "neon-mcp-server"],
        "env_template": {"NEON_API_KEY": "${NEON_API_KEY}"},
        "fields": [{"key": "NEON_API_KEY", "label": "Neon API Key（console.neon.tech/api_keys）", "secret": True,
        "hintUrl": "https://console.neon.tech/account/keys"}],
    },
    # ---------- T2 批次2：电商 / AI / 监控 ----------
    "square": {
        "label": "Square POS",
        "description": "让员工查 Square 商户/商品/订单（需 Access Token）",
        "category": "电商财务",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "square-mcp-server"],
        "env_template": {"SQUARE_ACCESS_TOKEN": "${SQUARE_ACCESS_TOKEN}"},
        "fields": [{"key": "SQUARE_ACCESS_TOKEN", "label": "Square Access Token（developer.squareup.com）", "secret": True,
        "hintUrl": "https://developer.squareup.com/apps"}],
    },
    "webflow": {
        "label": "Webflow",
        "description": "让员工管理 Webflow 站点/页面/CMS（需 API Token）",
        "category": "设计创意",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "webflow-mcp-server"],
        "env_template": {"WEBFLOW_API_TOKEN": "${WEBFLOW_API_TOKEN}"},
        "fields": [{"key": "WEBFLOW_API_TOKEN", "label": "Webflow API Token（webflow.com/dashboard/account/tokens）", "secret": True,
        "hintUrl": "https://webflow.com/dashboard/account/tokens"}],
    },
    "wordpress": {
        "label": "WordPress 站点",
        "description": "让员工读写 WordPress 文章/页面（需应用密码）",
        "category": "办公协作",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "mcp-wordpress"],
        "env_template": {
            "WORDPRESS_URL": "${WORDPRESS_URL}",
            "WORDPRESS_USERNAME": "${WORDPRESS_USERNAME}",
            "WORDPRESS_APP_PASSWORD": "${WORDPRESS_APP_PASSWORD}",
        },
        "fields": [
            {"key": "WORDPRESS_URL", "label": "站点地址（https://xxx.com）", "secret": False},
            {"key": "WORDPRESS_USERNAME", "label": "用户名", "secret": False},
            {"key": "WORDPRESS_APP_PASSWORD", "label": "应用密码（用户→应用密码 生成）", "secret": True,
        "hintUrl": "https://wordpress.com/me/security"},
        ],
    },
    "dify": {
        "label": "Dify（AI 工作流）",
        "description": "让员工调 Dify 应用/工作流（需 API Key）",
        "category": "AI 工具",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "dify-mcp-server"],
        "env_template": {"DIFY_API_KEY": "${DIFY_API_KEY}", "DIFY_BASE_URL": "${DIFY_BASE_URL}"},
        "fields": [
            {"key": "DIFY_API_KEY", "label": "Dify API Key（应用→API 访问）", "secret": True,
        "hintUrl": "https://cloud.dify.ai/apps"},
            {"key": "DIFY_BASE_URL", "label": "Dify 地址（默认 https://api.dify.ai/v1）", "secret": False},
        ],
    },
    "fireflies": {
        "label": "Fireflies（会议纪要）",
        "description": "让员工搜索会议录音/摘要（需 API Key）",
        "category": "监控客服",
        "transport": "stdio",
        "command": "npx",
        "args_template": ["-y", "fireflies-mcp-server"],
        "env_template": {"FIREFLIES_API_KEY": "${FIREFLIES_API_KEY}"},
        "fields": [{"key": "FIREFLIES_API_KEY", "label": "Fireflies API Key（app.fireflies.ai/api）", "secret": True,
        "hintUrl": "https://app.fireflies.ai/settings/api"}],
    },
}

def _read_config_yaml(home: str) -> dict[str, Any]:
    path = os.path.join(home, "config.yaml")
    if not os.path.isfile(path):
        return {}
    try:
        import yaml

        with open(path, encoding="utf-8") as f:
            raw = yaml.safe_load(f) or {}
        return raw if isinstance(raw, dict) else {}
    except Exception:
        return {}


def _write_config_yaml(home: str, data: dict[str, Any]) -> None:
    import yaml

    os.makedirs(home, exist_ok=True)
    with open(os.path.join(home, "config.yaml"), "w", encoding="utf-8") as f:
        yaml.safe_dump(data, f, sort_keys=False, allow_unicode=True)


def _load_mcp_servers(home: str) -> dict[str, dict[str, Any]]:
    raw = _read_config_yaml(home)
    servers = raw.get("mcp_servers")
    if not isinstance(servers, dict):
        return {}
    return {k: v for k, v in servers.items() if isinstance(v, dict)}


def _save_mcp_server(home: str, name: str, server_config: dict[str, Any]) -> None:
    """Persist one mcp server through Hermes' own validation path."""
    try:
        from hermes_cli.mcp_security import validate_mcp_server_entry
    except Exception:
        validate_mcp_server_entry = None  # type: ignore[assignment]
    if validate_mcp_server_entry is not None:
        issues = validate_mcp_server_entry(name, server_config)
        if issues:
            raise ValueError("配置被安全校验拒绝: " + "; ".join(str(x) for x in issues))
    raw = _read_config_yaml(home)
    raw.setdefault("mcp_servers", {})
    raw["mcp_servers"][name] = server_config
    _write_config_yaml(home, raw)


def _render_template(template_id: str, params: dict[str, Any]) -> dict[str, Any]:
    tpl = MCP_TEMPLATES.get(template_id)
    if not tpl:
        raise ValueError("未知模板: " + template_id)
    if tpl["transport"] == "stdio":
        cmd = tpl.get("command") or ""
        args_template = tpl.get("args_template") or []
        # 模板字段填充
        args = []
        for a in args_template:
            for field in tpl.get("fields", []):
                key = field["key"]
                if "${" + key + "}" in a:
                    val = str(params.get(key) or "").strip()
                    if not val:
                        raise ValueError("请填写: " + field["label"])
                    a = a.replace("${" + key + "}", val)
            if a:
                args.append(a)
        # 命令本身也允许 ${CMD} 占位
        cmd = cmd.replace("${CMD}", str(params.get("CMD") or "npx").strip() or "npx")
        server: dict[str, Any] = {"command": cmd, "args": args, "enabled": True}
        # 环境变量模板（API Key / Token 型连接器）：只把填写的值写入 env，空值跳过
        env_template = tpl.get("env_template") or {}
        env: dict[str, str] = {}
        for env_key, env_val_tpl in env_template.items():
            rendered = env_val_tpl
            for field in tpl.get("fields", []):
                fkey = field["key"]
                if "${" + fkey + "}" in rendered:
                    val = str(params.get(fkey) or "").strip()
                    if not val:
                        raise ValueError("请填写: " + field["label"])
                    rendered = rendered.replace("${" + fkey + "}", val)
            if rendered:
                env[env_key] = rendered
        if env:
            server["env"] = env
        return server
    if tpl["transport"] == "http":
        url = str(params.get("URL") or "").strip()
        if not url:
            raise ValueError("请填写 MCP 服务地址")
        server = {"url": url, "enabled": True}
        bearer = str(params.get("BEARER") or "").strip()
        if bearer:
            server["headers"] = {"Authorization": "Bearer " + bearer}
        return server
    raise ValueError("不支持的模板类型")


def list_mcp(home: str) -> dict[str, Any]:
    servers = _load_mcp_servers(home)
    items = []
    for name, cfg in servers.items():
        enabled = cfg.get("enabled", True)
        if isinstance(enabled, str):
            enabled = enabled.lower() in {"true", "1", "yes"}
        items.append(
            {
                "name": name,
                "enabled": bool(enabled),
                "command": str(cfg.get("command") or ""),
                "args": list(cfg.get("args") or []),
                "url": str(cfg.get("url") or ""),
                "transport": "http" if cfg.get("url") else "stdio",
            }
        )
    return {
        "templates": [
            {
                "id": k,
                "label": v["label"],
                "description": v["description"],
                "category": v.get("category", "通用"),
                "fields": v.get("fields", []),
            }
            for k, v in MCP_TEMPLATES.items()
        ],
        "servers": items,
    }


def set_mcp(home: str, params: dict[str, Any]) -> dict[str, Any]:
    name = str(params.get("name") or "").strip()
    if not name:
        raise ValueError("连接器名称必填")
    template_id = str(params.get("template") or "custom-stdio").strip()
    server_config = _render_template(template_id, params.get("fields") or {})
    if "enabled" in params:
        server_config["enabled"] = bool(params["enabled"])
    _save_mcp_server(home, name, server_config)
    return {"name": name, "saved": True, "config": {"command": server_config.get("command", ""), "url": server_config.get("url", ""), "enabled": server_config.get("enabled", True)}}


def remove_mcp(home: str, params: dict[str, Any]) -> dict[str, Any]:
    name = str(params.get("name") or "").strip()
    servers = _load_mcp_servers(home)
    if name not in servers:
        return {"removed": False, "error": "连接器不存在"}
    raw = _read_config_yaml(home)
    raw["mcp_servers"].pop(name, None)
    if not raw["mcp_servers"]:
        raw.pop("mcp_servers", None)
    _write_config_yaml(home, raw)
    return {"removed": True, "name": name}


def _probe_http_url(url: str) -> dict[str, Any]:
    """真实 HTTP 握手探测（带超时），返回诚实连通性结论，不把"格式对"当"可用"。"""
    req = urllib.request.Request(url, method="GET", headers={"User-Agent": "bosimao-probe/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=3.0) as resp:
            status = getattr(resp, "status", 200)
        return {"ok": True, "verified": True, "detail": f"HTTP 连接成功（状态码 {status}）"}
    except urllib.error.HTTPError as exc:
        if exc.code in (401, 403):
            return {"ok": False, "verified": True, "outcome": "auth_expired", "error": "连接授权已失效"}
        if exc.code == 410:
            return {"ok": False, "verified": True, "outcome": "revoked", "error": "连接资源已撤销"}
        return {"ok": True, "verified": True, "detail": f"HTTP 服务可达（状态码 {exc.code}）"}
    except Exception as exc:  # noqa: BLE001 - 探测必须兜底所有连接失败形态
        return {"ok": False, "verified": False, "error": f"连接失败: {exc.__class__.__name__}: {exc}"}


def probe_mcp(home: str, params: dict[str, Any]) -> dict[str, Any]:
    name = str(params.get("name") or "").strip()
    servers = _load_mcp_servers(home)
    cfg = servers.get(name)
    if not cfg:
        return {"ok": False, "error": "连接器不存在"}
    url = str(cfg.get("url") or "").strip()
    if url:
        if not (url.startswith("http://") or url.startswith("https://")):
            return {"ok": False, "error": "HTTP 地址必须以 http(s):// 开头"}
        return _probe_http_url(url)
    command = str(cfg.get("command") or "").strip()
    if not command:
        return {"ok": False, "error": "缺少启动命令"}
    # stdio 连接器无法在不启动子进程的情况下真实验证连通性：
    # 明确返回"未验证"，绝不把"命令存在/格式对"伪装成 ok:true。
    # 例外：本地文件系统型连接器（args 内即真实存在的本地目录）——目录
    # 存在且可读是真实可验证的事实，worker 启动时由 MCP 客户端拉起进程，
    # 这里对目录做诚实校验，不伪装也不误杀。
    args = cfg.get("args") if isinstance(cfg.get("args"), list) else []
    local_dirs = [a for a in args if isinstance(a, str) and os.path.isdir(a)]
    if local_dirs:
        readable = all(os.access(d, os.R_OK) for d in local_dirs)
        return {
            "ok": readable,
            "verified": readable,
            "outcome": "connected" if readable else "failed",
            "error": None if readable else "本地目录不可读",
        }
    return {"ok": False, "unverified": True, "error": "stdio 连接器无法静态探测，启动时连接"}
