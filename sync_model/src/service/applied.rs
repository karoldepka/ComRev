//! The operations applied lately, and those being applied just now.

use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};

use crate::operations::AppliedOperations;

/// Those who apply the same operation take turns with it.
type Turn = tokio::sync::Mutex<()>;

#[derive(Default)]
pub(super) struct Applied {
    answers: Mutex<AppliedOperations>,
    /// The operations being applied right now.
    turns: Mutex<HashMap<String, Weak<Turn>>>,
}

impl Applied {
    /// The answer of an operation, applied once: sent again (its answer got lost, or is still on its way), it gets the
    /// same answer, without being applied or announced twice. One without an id is applied each time.
    pub(super) async fn once(&self, id: &str, apply: impl Future<Output = anyhow::Result<Vec<u8>>>) -> anyhow::Result<Vec<u8>> {
        if id.is_empty() {
            return apply.await;
        }
        let turn = self.turn(id);
        let _turn = turn.lock().await;
        if let Some(answer) = lock(&self.answers).answer(id) {
            tracing::info!("operation {id} was applied before: same answer again");
            return Ok(answer);
        }
        let answer = apply.await?;
        lock(&self.answers).remember(id, &answer);
        Ok(answer)
    }

    fn turn(&self, id: &str) -> Arc<Turn> {
        let mut turns = lock(&self.turns);
        turns.retain(|_, turn| turn.strong_count() > 0);
        turns.get(id).and_then(Weak::upgrade).unwrap_or_else(|| {
            let turn = Arc::<Turn>::default();
            turns.insert(id.to_string(), Arc::downgrade(&turn));
            turn
        })
    }
}

/// Poisoned only if a thread panicked while holding it: what is in it is still right (no entry is half-written).
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}
