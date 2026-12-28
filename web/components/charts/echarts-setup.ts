/**
 * ECharts, tree-shaken to what the console draws: lines, bars, and the dots that mark a lone point on a
 * line, with tooltips and legends. A series type left out here is dropped without an error in a
 * production build, so test/echarts-setup.test.tsx draws each chart with this list. The text
 * alternative is the console's own (describe.ts), so ECharts' aria module isn't loaded. SVG rendering: crisp at any zoom, and the data here is small.
 * Loaded on demand by <EChart>, so pages without a chart never download it.
 */
import { BarChart, LineChart, ScatterChart } from "echarts/charts";
import { GridComponent, LegendComponent, TooltipComponent } from "echarts/components";
import * as echarts from "echarts/core";
import { SVGRenderer } from "echarts/renderers";

echarts.use([LineChart, BarChart, ScatterChart, GridComponent, TooltipComponent, LegendComponent, SVGRenderer]);

export { echarts };
