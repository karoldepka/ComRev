import ColumnsSetupPage from '../../../../components/ClientColumnsSetupPage';

export default async function ColumnsPage({ params }: { params: Promise<{ tableId: string }> }) {
  const { tableId } = await params;
  return (
    <main className="page-shell">
      <ColumnsSetupPage tableId={tableId} />
    </main>
  );
}
