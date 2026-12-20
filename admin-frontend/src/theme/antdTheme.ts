/**
 * antd 5 主题 token 映射
 *
 * 所有业务页面都通过 `theme.useToken()` 取色（token.colorPrimary / colorSuccess /
 * colorTextTertiary …），因此这里的改动会自动传导到全部 10 个页面，无需逐页改色。
 *
 * 色值与 src/styles/tokens.css 一一对应，改色时两处同步。
 * 设计规范见 docs/superpowers/specs/2026-02-14-admin-ui-redesign-design.md
 */
import type { ThemeConfig } from 'antd'

export const antdTheme: ThemeConfig = {
  token: {
    /* ── 品牌与语义色 ─────────────────────────────────── */
    colorPrimary: '#1B4F8A', // 政务蓝
    colorSuccess: '#2E7D5B', // 松绿（原 #52C41A 过艳）
    colorWarning: '#B8860B', // 赭金（原 #FAAD14 过亮）
    colorError: '#B01F24', // 党建红（原 #FF4D4F，与品牌色统一）
    colorInfo: '#1B4F8A',
    colorLink: '#1B4F8A',

    /* ── 底色与描边 ───────────────────────────────────── */
    colorBgLayout: '#F4F6F9',
    colorBgContainer: '#FFFFFF',
    colorBorder: '#E4E9F0',
    colorBorderSecondary: '#EFF3F7',

    /* ── 文字三级灰阶 ─────────────────────────────────── */
    colorText: '#1F2937',
    colorTextSecondary: '#6B7280',
    colorTextTertiary: '#8A93A0',
    colorTextQuaternary: '#AEB6C0',
    colorTextHeading: '#16233A',

    /* ── 形状 ─────────────────────────────────────────── */
    borderRadius: 8,
    borderRadiusLG: 10,
    borderRadiusSM: 6,

    /* ── 字号与控件高度（设计稿基准） ─────────────────── */
    fontSize: 13,
    controlHeight: 34,
    controlHeightSM: 28,
    controlHeightLG: 42,

    /* ── 字体：正文黑体，标题用衬线由各页面自行指定 ───── */
    fontFamily:
      '"Noto Sans SC","Microsoft YaHei","PingFang SC",-apple-system,"Segoe UI",sans-serif',

    /* ── 阴影：卡片默认无阴影，只保留浮层阴影 ─────────── */
    boxShadowTertiary: 'none',
    boxShadowSecondary: '0 8px 24px rgba(15,35,60,0.10)',
    boxShadow: '0 8px 24px rgba(15,35,60,0.10)',
  },

  components: {
    /* 仅保留行分隔线。固定列和勾选行使用实色，滚动时不会透出后面的文字。 */
    Table: {
      headerBg: '#EDF5FC',
      headerColor: '#284867',
      headerSplitColor: 'transparent',
      borderColor: '#EAF0F6',
      rowHoverBg: '#F1F7FD',
      rowSelectedBg: '#E5F1FD',
      rowSelectedHoverBg: '#D8EAFB',
      cellPaddingBlock: 12,
      cellPaddingInline: 14,
      headerBorderRadius: 0,
    },

    /* 卡片：纯白 + 1px 描边，无阴影 */
    Card: {
      colorBorderSecondary: '#E4E9F0',
      paddingLG: 24,
      headerBg: 'transparent',
      headerFontSize: 15,
    },

    /* 菜单（顶部胶囊导航的下拉部分） */
    Menu: {
      itemSelectedBg: '#EAF1F8',
      itemSelectedColor: '#1B4F8A',
      itemHoverBg: '#F4F6F9',
      itemBorderRadius: 8,
      itemHeight: 36,
    },

    /* 按钮：主按钮政务蓝 */
    Button: {
      primaryShadow: 'none',
      defaultShadow: 'none',
      dangerShadow: 'none',
      fontWeight: 500,
    },

    /* 输入控件：34px 高、8px 圆角、聚焦时淡蓝光环 */
    Input: { paddingBlock: 6, activeShadow: '0 0 0 3px rgba(27,79,138,0.10)' },
    InputNumber: { activeShadow: '0 0 0 3px rgba(27,79,138,0.10)' },
    Select: { optionSelectedBg: '#EAF1F8' },
    DatePicker: { activeShadow: '0 0 0 3px rgba(27,79,138,0.10)' },

    /* 标签：胶囊化 */
    Tag: { borderRadiusSM: 999 },

    /* 弹窗与抽屉 */
    Modal: { borderRadiusLG: 12, titleFontSize: 16 },
    Drawer: { paddingLG: 24 },

    /* 分页：右对齐由页面控制，此处只统一尺寸 */
    Pagination: { itemSize: 30, borderRadius: 8 },

    /* 步骤/标签页：选中态用主色下划线 */
    Tabs: { inkBarColor: '#1B4F8A', itemSelectedColor: '#1B4F8A', titleFontSize: 13 },

    /* 空状态与骨架屏 */
    Empty: { colorTextDescription: '#8A93A0' },
  },
}
