/** @type {import('next').NextConfig} */
// 全 Firebase 免費（Spark）版：靜態輸出到 out/，由 Firebase Hosting 提供，
// 不需要 App Hosting（Blaze）。動態路由 /courses/<id>、/teachers/<name>
// 只產生一個殼頁（_），Hosting rewrite 把實際網址導到殼頁，
// 前端再從網址列讀參數（見 src/lib/routeParam.ts）。
const nextConfig = {
  output: "export",
  trailingSlash: true,
  images: { unoptimized: true },
};
export default nextConfig;
