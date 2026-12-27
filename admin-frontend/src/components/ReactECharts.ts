import EChartsReactCore from 'echarts-for-react/esm/core'
import { echarts } from './chartEngine'

// 沿用 echarts-for-react 的实例接口，供助手通过 ref 获取当前图表。
export default class ReactECharts extends EChartsReactCore {
  protected echarts = echarts
}
