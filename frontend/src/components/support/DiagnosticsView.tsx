import EnvironmentCard from './EnvironmentCard';
import LogsCard from './LogsCard';

export default function DiagnosticsView() {
  return (
    <div className="space-y-6">
      <LogsCard />
      <EnvironmentCard />
    </div>
  );
}
