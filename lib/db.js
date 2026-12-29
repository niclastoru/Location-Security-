// Supabase wirft keine Fehler von selbst
async function db(query) {
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return data;
}

// Aktualisiert die Zeile oder legt sie an. Braucht keinen Unique-Constraint
// und überschreibt nur die angegebenen Spalten.
async function saveRow(supabase, table, keys, row) {
    const match = Object.fromEntries(keys.map(key => [key, row[key]]));
    const updated = await db(supabase.from(table).update(row).match(match).select());
    if (!updated.length) await db(supabase.from(table).insert(row));
}

module.exports = { db, saveRow };
