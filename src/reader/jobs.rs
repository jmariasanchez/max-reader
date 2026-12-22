//! Bounded progress channels. Dropping a panel's job cancels its producer, even
//! when a slow UI has filled the channel. Each job owns its own receiver.
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
    mpsc::{self, Receiver, SyncSender},
};

pub(super) struct Job<T> {
    cancel: Arc<AtomicBool>,
    updates: Receiver<anyhow::Result<Option<T>>>,
}

type Task = Box<dyn FnOnce() + Send>;

/// One document scanner per window. A page already in PDFKit or OCR cannot
/// be interrupted, but only the newest pending query should open another book.
#[derive(Default)]
pub(super) struct Scanner {
    latest: Arc<Mutex<Option<Task>>>,
    wake: Option<SyncSender<()>>,
}

impl Scanner {
    pub fn submit<T: Send + 'static>(
        &mut self,
        work: impl FnOnce(&AtomicBool, &mut dyn FnMut(T)) -> anyhow::Result<()> + Send + 'static,
    ) -> Job<T> {
        let (job, task) = Job::task(work);
        let sender = self.wake.get_or_insert_with(|| {
            let (tx, rx) = mpsc::sync_channel(1);
            let pending = self.latest.clone();
            std::thread::spawn(move || {
                while rx.recv().is_ok() {
                    let next = pending.lock().unwrap().take();
                    if let Some(run) = next {
                        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(run));
                    }
                }
            });
            tx
        });
        *self.latest.lock().unwrap() = Some(task);
        // A full channel already has a wakeup for the newest task.
        if let Err(mpsc::TrySendError::Disconnected(_)) = sender.try_send(()) {
            self.latest.lock().unwrap().take();
            self.wake = None;
        }
        job
    }
}

impl<T: Send + 'static> Job<T> {
    pub fn spawn(
        work: impl FnOnce(&AtomicBool, &mut dyn FnMut(T)) -> anyhow::Result<()> + Send + 'static,
    ) -> Self {
        let (job, task) = Self::task(work);
        std::thread::spawn(task);
        job
    }
    fn task(
        work: impl FnOnce(&AtomicBool, &mut dyn FnMut(T)) -> anyhow::Result<()> + Send + 'static,
    ) -> (Self, Task) {
        let cancel = Arc::new(AtomicBool::new(false));
        let flag = cancel.clone();
        let (tx, updates): (SyncSender<_>, _) = mpsc::sync_channel(8);
        let task = Box::new(move || {
            if flag.load(Ordering::Acquire) {
                return;
            }
            let result = work(&flag, &mut |value| {
                let _ = tx.send(Ok(Some(value)));
            });
            let _ = tx.send(result.map(|_| None));
        });
        (Self { cancel, updates }, task)
    }
    pub fn poll(&self) -> Option<anyhow::Result<Option<T>>> {
        match self.updates.try_recv() {
            Ok(value) => Some(value),
            Err(mpsc::TryRecvError::Empty) => None,
            Err(mpsc::TryRecvError::Disconnected) => {
                Some(Err(anyhow::anyhow!("Background worker stopped")))
            }
        }
    }
    pub fn cancel(&self) {
        self.cancel.store(true, Ordering::Release);
    }
}
impl<T> Drop for Job<T> {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::Release);
    }
}
