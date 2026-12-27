import * as echarts from 'echarts/core'
import {
  BarChart, GaugeChart, HeatmapChart, LineChart, PictorialBarChart, PieChart, RadarChart,
} from 'echarts/charts'
import {
  AriaComponent, DataZoomSliderComponent, GraphicComponent, GridComponent, LegendComponent,
  TitleComponent, TooltipComponent, VisualMapContinuousComponent,
} from 'echarts/components'
import { LabelLayout } from 'echarts/features'
import { CanvasRenderer } from 'echarts/renderers'

// 按管理端各页面实际使用的图形和交互注册。Canvas 同时用于助手的 PNG / PDF 导出。
echarts.use([
  CanvasRenderer, AriaComponent, GridComponent, TooltipComponent, LegendComponent, DataZoomSliderComponent,
  BarChart, LineChart, RadarChart,
  GaugeChart, HeatmapChart, PictorialBarChart, PieChart, GraphicComponent,
  TitleComponent, VisualMapContinuousComponent, LabelLayout,
])

export { echarts }
