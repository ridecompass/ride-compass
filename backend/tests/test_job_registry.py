"""`infrastructure/job_registry.py`——プロセス内のジョブ台帳が、終わったジョブを保持時間だけ引かせ、過ぎたら掃除すること。

台帳はプロセス大域にあり、前のテストのジョブが残っていてもよい（どのテストも自分の作ったジョブだけを引く）。
時計は`clock`で進める。

ここで見ないもの:
- 状態を進めること（値を入れるだけ）と、それがポーリングの応答（待ち・結果・失敗・404）へどう出るか → `test_routes_generate.py`
"""

from app.infrastructure import job_registry
from app.infrastructure.job_registry import JOB_TTL_SECONDS


def test_a_finished_job_can_be_polled_for_the_whole_ttl_and_is_dropped_after_it(clock):
    """保持時間は画面のポーリングの打ち切りと同じで、待っている画面が掃除済みのジョブを引かない。"""
    job_id = job_registry.create_job()
    job_registry.set_done(job_id, "result")

    clock.tick(JOB_TTL_SECONDS)
    job_registry.create_job()
    assert job_registry.get_job(job_id) is not None

    clock.tick(1)
    job_registry.create_job()
    assert job_registry.get_job(job_id) is None


def test_the_sequel_of_a_finished_job_is_kept_for_the_ttl_counted_again_from_each_time_it_is_asked_for(clock):
    """続きを探す材料は、頼まれるたびに保持時間を数え直す（続けて頼む人の材料が途中で消えない）。過ぎたら渡さない。"""
    job_id, plain = job_registry.create_job(), job_registry.create_job()
    job_registry.set_done(job_id, "result", "sequel")
    job_registry.set_done(plain, "result")

    clock.tick(JOB_TTL_SECONDS)
    assert job_registry.renewed_sequel(job_id) == "sequel"
    clock.tick(JOB_TTL_SECONDS)
    job_registry.create_job()
    assert job_registry.renewed_sequel(job_id) == "sequel"
    assert job_registry.renewed_sequel(plain) is None

    clock.tick(JOB_TTL_SECONDS + 1)
    assert job_registry.renewed_sequel(job_id) is None
