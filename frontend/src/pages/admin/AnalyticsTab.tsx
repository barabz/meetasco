import type { TabProps } from './shared';
import { AnalyticsInsights } from './InsightSections';

/** Analytics: everything is driven by the shared insights payload. */
export default function AnalyticsTab(_props: TabProps) {
  return <AnalyticsInsights />;
}
