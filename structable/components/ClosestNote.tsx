/** Said above a list that has nothing for what was typed and shows the closest entries instead (utils/listSearch.ts). */
export default function ClosestNote({ query, closest }: { query: string; closest: boolean }) {
  if (!closest) return null;
  return <p className="closest-note" role="status">Nothing matches “{query.trim()}”. Closest:</p>;
}
