import { RefreshCw } from "lucide-react";

export function StatusLine({
  loading,
  error,
  count,
  label,
}: {
  loading: boolean;
  error: string | null;
  count?: number | null;
  label?: string;
}) {
  if (loading) {
    return (
      <div className="status-line">
        <RefreshCw size={16} className="spin" />
        Loading
      </div>
    );
  }
  if (error) return <div className="status-line error">{error}</div>;
  if (count != null && label)
    return (
      <div className="status-line">
        {count.toLocaleString()} {label}
      </div>
    );
  return null;
}
