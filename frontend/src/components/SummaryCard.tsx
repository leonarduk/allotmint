import type { ReactNode } from "react";

type SummaryCardProps = {
  label: string;
  icon: ReactNode;
  value: string;
  secondary?: string;
  accentColor?: string;
  note?: string;
  children?: ReactNode;
};

export function SummaryCard({
  label,
  icon,
  value,
  secondary,
  accentColor,
  note,
  children,
}: SummaryCardProps) {
  return (
    <div style={{ minWidth: "12rem", flex: "1 1 12rem" }}>
      <div
        style={{
          fontSize: "1rem",
          color: "var(--summary-card-label)",
          display: "flex",
          alignItems: "center",
          gap: "0.25rem",
        }}
      >
        {icon}
        {label}
      </div>
      <div
        style={{
          fontSize: "2rem",
          fontWeight: "bold",
          color: accentColor ?? "var(--summary-card-value)",
          display: "flex",
          alignItems: "baseline",
          flexWrap: "wrap",
          columnGap: "0.5rem",
        }}
      >
        <span>{value}</span>
        {secondary && (
          <span
            style={{
              fontSize: "1rem",
              fontWeight: "normal",
              color: accentColor ?? "var(--summary-card-label)",
            }}
          >
            {secondary}
          </span>
        )}
      </div>
      {note && (
        <div
          role="status"
          style={{
            fontSize: "0.75rem",
            color: "var(--summary-card-label)",
            marginTop: "0.25rem",
          }}
        >
          {note}
        </div>
      )}
      {children}
    </div>
  );
}
