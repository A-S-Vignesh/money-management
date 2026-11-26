"use client";

// One CSV cell. Strings are always quoted. A leading = + - @ (or tab/CR)
// is prefixed with ' so spreadsheet apps don't evaluate the cell as a
// formula — exported descriptions can come from imported bank statements
// (CSV/formula injection). Objects (e.g. populated refs) are JSON-encoded
// instead of printing "[object Object]".
function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  let s = typeof value === "string" ? value : JSON.stringify(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export default function ExportCSVButton({
  data = [],
  filename = "data.csv",
  label = "Export CSV",
}: {
  // Rows are plain records (Mongo docs serialised to JSON).
  data?: object[];
  filename?: string;
  label?: string;
}) {
  const handleExport = () => {
    if (!data || data.length === 0) return;

    const rows = data as Record<string, unknown>[];
    const headers = Object.keys(rows[0]).filter((key) => key !== "_id");

    const csvRows = [
      headers.join(","), // Header row
      ...rows.map((row) =>
        headers.map((field) => csvCell(row[field])).join(",")
      ),
    ];

    const csvContent = csvRows.join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);

    const link = document.createElement("a");
    link.href = url;
    link.setAttribute("download", filename);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <button
      onClick={handleExport}
      className="px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 flex items-center gap-2"
    >
      {label}
    </button>
  );
}
