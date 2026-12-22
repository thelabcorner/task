//! Bounded native replay. IPC clones Arc handles, never sample payloads.
use std::{collections::VecDeque, sync::Arc};

pub struct SnapshotRing<T> {
    samples: VecDeque<Arc<T>>,
    capacity: usize,
}
impl<T> SnapshotRing<T> {
    pub fn new(initial: Arc<T>, capacity: usize) -> Self {
        let mut samples = VecDeque::with_capacity(capacity.max(1));
        samples.push_back(initial);
        Self { samples, capacity: capacity.max(1) }
    }
    pub fn publish(&mut self, sample: Arc<T>) {
        if self.samples.len() == self.capacity { self.samples.pop_front(); }
        self.samples.push_back(sample);
    }
    pub fn latest(&self) -> Arc<T> { self.samples.back().expect("nonempty snapshot ring").clone() }
    pub fn latest_since(&self, sequence: u64, number: impl Fn(&T) -> u64) -> Option<Arc<T>> {
        self.samples.back().filter(|sample| number(sample) > sequence).cloned()
    }
    /// Oldest first; over-capacity loss affects only the oldest captured history.
    pub fn all_since(&self, sequence: u64, number: impl Fn(&T) -> u64) -> Vec<Arc<T>> {
        self.samples.iter().filter(|sample| number(sample) > sequence).cloned().collect()
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn chronological_replay_and_bounded_eviction() {
        let mut ring = SnapshotRing::new(Arc::new(0_u64), 3);
        for n in 1..=4 { ring.publish(Arc::new(n)); }
        assert_eq!(ring.all_since(0, |n| *n).iter().map(|n| **n).collect::<Vec<_>>(), vec![2,3,4]);
        assert_eq!(ring.all_since(3, |n| *n).iter().map(|n| **n).collect::<Vec<_>>(), vec![4]);
        assert!(ring.all_since(4, |n| *n).is_empty());
        assert_eq!(ring.latest_since(1, |n| *n).as_deref(), Some(&4));
    }
}