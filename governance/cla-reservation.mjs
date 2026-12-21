// SQL adapters return all rows. One atomic insert across all incarnations
// of the same relay. A missing acknowledgement must never trigger a retry.
export function reservations(query) {
  const table =
    "CREATE TABLE IF NOT EXISTS claims (run TEXT NOT NULL, role TEXT NOT NULL, PRIMARY KEY(run,role))";
  query(table);
  return (run, role) => {
    if (
      typeof run !== "string" ||
      !/^[1-9][0-9]{0,15}$/.test(run) ||
      !Number.isSafeInteger(Number(run)) ||
      !["reader", "merge", "intake"].includes(role)
    )
      throw Error("Invalid reservation");
    const rows = query(
      "INSERT INTO claims(run,role) VALUES(?,?) ON CONFLICT(run,role) DO NOTHING RETURNING role",
      run,
      role,
    );
    if (rows.length === 0) return false;
    if (rows.length !== 1 || rows[0].role !== role)
      throw Error("Unconfirmed reservation");
    return true;
  };
}
