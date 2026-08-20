"""服务端唯一权威的三岗位中文业务能力注册表。

本模块是岗位业务能力的唯一事实来源（single source of truth）。
面向普通客户的每个岗位只暴露固定的一组公开字段；未知岗位一律
fail-closed（查询返回空、动作判断返回拒绝），绝不返回部分数据。

安全不变量（本模块代码强制，测试锁定）：
1. 对外发送、正式发布、资金操作、删除操作对全部岗位默认关闭，且只允许出现在
   默认关闭集合，不得进入默认允许或需确认集合；
2. 默认允许、需确认、默认关闭三个集合两两不相交；
3. 需确认动作执行前必须获得客户明确确认，默认不允许自动执行；
4. 注册表整体版本与每个岗位条目的 version 字段一致；
5. 未知岗位 / 未知动作一律拒绝（fail-closed），不猜测、不降级；
6. 注册表不可变：外部拿到的都是投影副本，改动不回流内部。
"""

from __future__ import annotations

from types import MappingProxyType
from typing import Any, Mapping

# 注册表版本：任何公开字段变更都必须递增该版本。
# v1 -> v2：新增需确认集合 confirmation_required 与条目版本字段 version。
REGISTRY_VERSION = 2

# 所有岗位默认关闭的动作（业务级动作名，非内部工具名）。
DENY_BY_DEFAULT: tuple[str, ...] = (
    "对外发送",
    "正式发布",
    "资金操作",
    "删除操作",
)

# 公开字段白名单：岗位对外可见字段仅限以下集合。
PUBLIC_FIELDS: tuple[str, ...] = (
    "job_code",
    "job_name",
    "version",
    "work_object",
    "required_materials",
    "default_allowed",
    "confirmation_required",
    "default_denied",
    "deliverables",
    "delivery_proof",
    "safety_note",
)


def _job(
    job_code: str,
    job_name: str,
    version: int,
    work_object: str,
    required_materials: tuple[str, ...],
    default_allowed: tuple[str, ...],
    confirmation_required: tuple[str, ...],
    deliverables: tuple[str, ...],
    delivery_proof: tuple[str, ...],
    safety_note: str,
) -> Mapping[str, Any]:
    """构造一个冻结的岗位条目。默认关闭集合固定为 DENY_BY_DEFAULT。"""
    return MappingProxyType({
        "job_code": job_code,
        "job_name": job_name,
        "version": version,
        "work_object": work_object,
        "required_materials": required_materials,
        "default_allowed": default_allowed,
        "confirmation_required": confirmation_required,
        "default_denied": DENY_BY_DEFAULT,
        "deliverables": deliverables,
        "delivery_proof": delivery_proof,
        "safety_note": safety_note,
    })


# 岗位编号即岗位名称（中文），无任何内部代号。
_JOBS: Mapping[str, Mapping[str, Any]] = MappingProxyType({
    "全栈开发工程师": _job(
        job_code="全栈开发工程师",
        job_name="全栈开发工程师",
        version=REGISTRY_VERSION,
        work_object="网站与软件应用的前后端开发、接口联调、缺陷修复与上线支持。",
        required_materials=("需求说明", "设计稿或原型", "接口文档", "现有代码资料", "开发与测试环境信息"),
        default_allowed=("任务受理", "资料阅读", "草稿制作", "方案设计", "内部进度汇报"),
        confirmation_required=("代码合并", "环境配置变更"),
        deliverables=("可运行的软件代码", "构建产物", "功能说明文档", "测试结果"),
        delivery_proof=("代码提交记录", "构建产物校验值", "测试报告", "上线记录"),
        safety_note="仅在授权范围内修改指定系统；不得对外发送内部资料；正式发布与资金操作须另行审批。",
    ),
    "电商运营": _job(
        job_code="电商运营",
        job_name="电商运营",
        version=REGISTRY_VERSION,
        work_object="店铺与商品运营、活动策划、数据分析、客户与订单管理。",
        required_materials=("店铺与商品资料", "活动需求", "销售与流量数据", "客户订单信息", "素材库"),
        default_allowed=("任务受理", "资料阅读", "方案策划", "数据整理", "内部进度汇报"),
        confirmation_required=("商品信息修改", "活动配置提交"),
        deliverables=("运营方案", "活动配置说明", "数据报表", "复盘报告"),
        delivery_proof=("方案确认记录", "活动配置截图", "数据报表文件", "复盘记录"),
        safety_note="价格与资金相关操作一律默认关闭，须另行授权；不得对外发送经营数据；删除操作须审批。",
    ),
    "视频制作": _job(
        job_code="视频制作",
        job_name="视频制作",
        version=REGISTRY_VERSION,
        work_object="短视频与宣传片的脚本创作、拍摄、剪辑、包装与成片交付。",
        required_materials=("脚本需求", "原始素材", "品牌规范与文案", "配音与音乐素材", "交付格式要求"),
        default_allowed=("任务受理", "资料阅读", "脚本创作", "剪辑制作", "内部进度汇报"),
        confirmation_required=("成片导出", "剪辑版本定稿"),
        deliverables=("成片视频", "字幕文件", "封面与缩略图", "剪辑工程文件", "交付说明"),
        delivery_proof=("成片文件校验值", "交付清单", "审核确认记录"),
        safety_note="成片对外发布一律默认关闭，须经审核确认；不得删除原始素材；素材仅用于授权用途。",
    ),
})

_KnownJob = Mapping[str, Any]

# 业务模板编号 -> 岗位编号的唯一映射（内部模板代号 -> 正式中文岗位名）。
# 该映射是只读快照；新增模板必须同时登记岗位条目，禁止猜测或模糊匹配。
BUNDLE_TO_JOB: Mapping[str, str] = MappingProxyType({
    "fullstack-dev": "全栈开发工程师",
    "ecommerce-operations": "电商运营",
    "video-production": "视频制作",
})


def resolve_bundle_job(bundle_id: str | None) -> dict[str, Any] | None:
    """按业务模板编号解析唯一岗位。

    fail-closed：空值、未知模板、大小写变体、前后空白、非字符串入参
    一律返回 None，不自动 trim、不做大小写折叠、不猜测。
    返回的岗位条目必须已存在于注册表且版本与 REGISTRY_VERSION 一致
    （否则返回 None）。
    """
    if not isinstance(bundle_id, str) or bundle_id not in BUNDLE_TO_JOB:
        return None
    job_code = BUNDLE_TO_JOB[bundle_id]
    job = get_job(job_code)
    if job is None or job.get("version") != REGISTRY_VERSION:
        return None
    return job


def customer_catalog_entries() -> list[dict[str, Any]]:
    """客户岗位目录：只列 BUNDLE_TO_JOB 中可解析且版本一致的岗位。

    每个条目提供 registry_version 与完整中文 business_capability 窄投影，
    外加 description/tags 供岗位卡片直接消费。未知映射或版本漂移的 Bundle
    一律不出现（fail-closed）。
    """
    entries: list[dict[str, Any]] = []
    for bundle_id in BUNDLE_TO_JOB:
        job = resolve_bundle_job(bundle_id)
        if job is None:
            continue
        entries.append({
            "bundle_id": bundle_id,
            "registry_version": REGISTRY_VERSION,
            "description": job["work_object"],
            "tags": list(job["deliverables"]),
            "business_capability": job,
        })
    return entries


def list_jobs() -> list[dict[str, Any]]:
    """返回全部岗位的公开投影列表（每项都是副本，改动不回流）。"""
    return [public_projection(job) for job in _JOBS.values()]


def get_job(job_code: str | None) -> dict[str, Any] | None:
    """按岗位编号查询；未知岗位返回 None（fail-closed）。"""
    if not isinstance(job_code, str) or job_code not in _JOBS:
        return None
    return public_projection(_JOBS[job_code])


def is_known_job(job_code: str | None) -> bool:
    """岗位是否存在于注册表；非字符串或未知一律 False。"""
    return isinstance(job_code, str) and job_code in _JOBS


def public_projection(job: Mapping[str, Any]) -> dict[str, Any]:
    """把内部条目裁剪为公开白名单投影（副本，含默认关闭集合快照）。"""
    return {field: tuple(job[field]) if isinstance(job[field], tuple) else job[field]
            for field in PUBLIC_FIELDS}


def action_default_allowed(job_code: str | None, action: str | None) -> bool:
    """判断某动作对某岗位是否默认允许。

    fail-closed：未知岗位、未知动作、非字符串入参一律返回 False。
    """
    if not is_known_job(job_code) or not isinstance(action, str):
        return False
    job = _JOBS[job_code]
    if action in job["default_denied"]:
        return False
    return action in job["default_allowed"]
