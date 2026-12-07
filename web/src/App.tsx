import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import Layout from "./components/Layout";
import TracesPage from "./pages/TracesPage";
import TraceDetailPage from "./pages/TraceDetailPage";
import DatasetsPage from "./pages/DatasetsPage";
import DatasetDetailPage from "./pages/DatasetDetailPage";
import ExperimentsPage from "./pages/ExperimentsPage";
import ExperimentDetailPage from "./pages/ExperimentDetailPage";
import ExperimentComparePage from "./pages/ExperimentComparePage";

/**
 * 路由:/ 重定向 /traces(保留查询串,避免丢 ?embed=1);
 * 阶段二三新增 /datasets、/experiments(含 /experiments/compare 与详情);全部套 Layout。
 * /experiments/compare 是静态段,优先级高于 /experiments/:id。
 */
export default function App() {
  const location = useLocation();
  return (
    <Routes>
      <Route
        path="/"
        element={<Navigate to={{ pathname: "/traces", search: location.search }} replace />}
      />
      <Route element={<Layout />}>
        <Route path="/traces" element={<TracesPage />} />
        <Route path="/traces/:id" element={<TraceDetailPage />} />
        <Route path="/datasets" element={<DatasetsPage />} />
        <Route path="/datasets/:id" element={<DatasetDetailPage />} />
        <Route path="/experiments" element={<ExperimentsPage />} />
        <Route path="/experiments/compare" element={<ExperimentComparePage />} />
        <Route path="/experiments/:id" element={<ExperimentDetailPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/traces" replace />} />
    </Routes>
  );
}
