"use client";
import Link from "next/link";
import { BackButton } from "@/components/back";
import { useAppData, deleteReview, toggleLike, reportReview } from "@/lib/store";
import { useAuthState, signOutUser } from "@/lib/auth";
import { isMine } from "@/lib/account";
import { ReviewCard, showToast } from "@/components/ui";
import { APP_VERSION } from "@/lib/version";
import { InviteStatusCard, useInviteNotes } from "@/components/invite";

export default function MyPage() {
  const data = useAppData();
  const auth = useAuthState();
  const uid = auth.user && !auth.user.isAnonymous ? auth.user.uid : null;
  const invite = useInviteNotes();
  const mine = data.reviews.filter((r) => isMine(r, uid, data.device));
  return (
    <div>
      <BackButton />
      <h1>我的</h1>
      <p className="muted small">不用登入，文章以這台裝置認定（一裝置一門課一則）。</p>
      <p><Link href="/schedule">我的排課 →</Link>・<Link href="/favorites">我的收藏 →</Link>・<Link href="/rules">使用規則</Link>・<Link href="/changelog">更新說明（v{APP_VERSION}）</Link></p>
      <InviteStatusCard />
      <h2>我的文章</h2>
      {mine.length === 0 && <p className="muted">還沒有發表評價。</p>}
      <div className="review-grid">
      {mine.map((r) => (
        <div key={r.id}>
          <p className="small muted" style={{ marginBottom: 4 }}>
            <a href={`/courses/${encodeURIComponent(r.courseId)}/`}><b>{r.courseName}</b>・{r.teacher}</a>
            {r.status === "hidden" && <span className="demo-tag">已被檢舉自動隱藏，待管理員確認</span>}
          </p>
          <ReviewCard r={invite.withText(r)} locked={!invite.allowed} liked={data.likes.has(r.id)} reported={data.reports.has(r.id)}
            onLike={async () => { await toggleLike(r, data.reviews, data.likes.has(r.id)); data.refresh(); }}
            onReport={async () => { await reportReview(r, data.reviews, "其他"); data.refresh(); showToast("已送出檢舉，謝謝你"); }} />
          <p className="row gap">
            <Link className="btn secondary" href={`/post?edit=${r.id}`}>編輯</Link>
            <button className="btn secondary" onClick={async () => {
              if (confirm("確定刪除這則評價？")) { await deleteReview(r.id, data.reviews); data.refresh(); }
            }}>刪除</button>
          </p>
        </div>
      ))}
      </div>
      <p className="muted small" style={{ marginTop: 32 }}>
        {auth.user && !auth.user.isAnonymous
          ? <>管理員已登入（{auth.user.email}）・<Link href="/admin">管理後台</Link>・<button className="text-btn" onClick={() => signOutUser()}>登出</button></>
          : <Link href="/login">管理員登入</Link>}
      </p>
    </div>
  );
}
