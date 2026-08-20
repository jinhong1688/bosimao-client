export type EmployeeWorkObjectKind = 'project' | 'store' | 'media-library'
export type EmployeePermissionRisk = 'read' | 'draft' | 'reversible-write' | 'external-send' | 'publish' | 'financial' | 'delete'

export interface EmployeeRoleCapability {
  workObjectKinds: EmployeeWorkObjectKind[]
  requiredConnections: string[]
  defaultPermissions: EmployeePermissionRisk[]
  approvalRequiredFor: EmployeePermissionRisk[]
  forbiddenByDefault: EmployeePermissionRisk[]
  deliverables: string[]
  evidence: string[]
  harnessProtections: string[]
}

export const EMPLOYEE_ROLE_CAPABILITIES: Record<string, EmployeeRoleCapability> = {
  'fullstack-dev': {
    workObjectKinds: ['project'],
    requiredConnections: ['项目工作区'],
    defaultPermissions: ['read', 'draft', 'reversible-write'],
    approvalRequiredFor: ['publish', 'delete'],
    forbiddenByDefault: ['external-send', 'financial'],
    deliverables: ['代码变更说明', '测试结果', '风险与未完成事项'],
    evidence: ['修改文件清单', '可复跑测试命令与结果', '正式发布状态'],
    harnessProtections: ['长任务上下文保护', '修改前后差异核验', '发布前独立检查']
  },
  frontend: {
    workObjectKinds: ['project'],
    requiredConnections: ['项目工作区'],
    defaultPermissions: ['read', 'draft', 'reversible-write'],
    approvalRequiredFor: ['publish', 'delete'],
    forbiddenByDefault: ['external-send', 'financial'],
    deliverables: ['可运行界面', '交互说明', '前端测试结果'],
    evidence: ['页面变更清单', '测试结果', '视觉验收状态'],
    harnessProtections: ['多尺寸适配检查', '状态与错误路径检查', '发布前独立检查']
  },
  backend: {
    workObjectKinds: ['project'],
    requiredConnections: ['项目工作区'],
    defaultPermissions: ['read', 'draft', 'reversible-write'],
    approvalRequiredFor: ['publish', 'delete'],
    forbiddenByDefault: ['external-send', 'financial'],
    deliverables: ['服务接口', '数据与权限说明', '后端测试结果'],
    evidence: ['接口验证结果', '测试结果', '数据影响说明'],
    harnessProtections: ['权限边界复核', '数据变更保护', '发布前独立检查']
  },
  'ecommerce-operations': {
    workObjectKinds: ['store'],
    requiredConnections: ['店铺', '商品和订单资料'],
    defaultPermissions: ['read', 'draft'],
    approvalRequiredFor: ['reversible-write', 'external-send', 'publish', 'delete', 'financial'],
    forbiddenByDefault: [],
    deliverables: ['商品与销售分析', '运营方案草稿', '客服与售后建议'],
    evidence: ['读取范围', '草稿与正式状态', '客户确认记录'],
    harnessProtections: ['客户资料最小读取', '价格库存变更前重读', '重复操作防护']
  },
  'video-production': {
    workObjectKinds: ['media-library'],
    requiredConnections: ['品牌资料', '素材库', '输出目录'],
    defaultPermissions: ['read', 'draft'],
    approvalRequiredFor: ['external-send', 'publish', 'delete'],
    forbiddenByDefault: ['financial'],
    deliverables: ['脚本', '分镜', '初版成片与检查结果'],
    evidence: ['素材来源', '版权与品牌检查', '审核和发布状态'],
    harnessProtections: ['中间成果保存', '素材版本保护', '发布前风险阻断']
  }
}

export function getEmployeeRoleCapability(bundleId: string): EmployeeRoleCapability | null {
  return EMPLOYEE_ROLE_CAPABILITIES[bundleId] ?? null
}
