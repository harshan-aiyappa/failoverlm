/**
 * ECharts, tree-shaken to what the console draws: lines and bars, with tooltips, legends and
 * reference lines. The text alternative is the console's own (describe.ts), so ECharts' aria module
 * isn't loaded. SVG rendering: crisp at any zoom, and the data here is small.
 * Loaded on demand by <EChart>, so pages without a chart never download it.
 */
import { BarChart, LineChart } from "echarts/charts";
import { GridComponent, LegendComponent, MarkLineComponent, TooltipComponent } from "echarts/components";
import * as echarts from "echarts/core";
import { SVGRenderer } from "echarts/renderers";

echarts.use([LineChart, BarChart, GridComponent, TooltipComponent, LegendComponent, MarkLineComponent, SVGRenderer]);

export { echarts };
