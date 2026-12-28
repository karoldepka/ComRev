//! Which class inherits from which, along every kind of link (superclasses, parts, classes nested under classes).

use std::collections::{HashMap, HashSet};

type Links = HashMap<String, Vec<String>>;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ClassTree {
    superclasses: Links,
    subclasses: Links,
}

impl ClassTree {
    /// `links`: (subclass, superclass).
    pub fn new(links: impl IntoIterator<Item = (String, String)>) -> Self {
        let mut tree = Self::default();
        for (subclass, superclass) in links {
            tree.superclasses.entry(subclass.clone()).or_default().push(superclass.clone());
            tree.subclasses.entry(superclass).or_default().push(subclass);
        }
        tree
    }

    /// The class and everything it inherits from.
    pub fn lineage<'a>(&'a self, class_id: &'a str) -> HashSet<&'a str> {
        reached([class_id], &self.superclasses)
    }

    /// The class itself, or else the nearest classes it inherits from, that are `wanted` (several at the same distance).
    pub fn nearest<'a>(&'a self, class_id: &'a str, wanted: impl Fn(&str) -> bool) -> Vec<&'a str> {
        let mut seen: HashSet<&'a str> = HashSet::from([class_id]);
        let mut level = vec![class_id];
        while !level.is_empty() {
            let found: Vec<&'a str> = level.iter().copied().filter(|class_id| wanted(class_id)).collect();
            if !found.is_empty() {
                return found;
            }
            let above = level.iter().filter_map(|class_id| self.superclasses.get(*class_id)).flatten().map(String::as_str);
            level = above.filter(|class_id| seen.insert(class_id)).collect();
        }
        vec![]
    }

    /// The classes and everything that inherits from them.
    pub fn with_subclasses<'a>(&'a self, class_ids: impl IntoIterator<Item = &'a str>) -> HashSet<&'a str> {
        reached(class_ids, &self.subclasses)
    }

    /// The classes with everything they inherit from, and everything that inherits from them.
    pub fn family<'a>(&'a self, class_ids: impl IntoIterator<Item = &'a str>) -> HashSet<&'a str> {
        let class_ids: Vec<&str> = class_ids.into_iter().collect();
        let mut family = self.with_subclasses(class_ids.iter().copied());
        family.extend(reached(class_ids, &self.superclasses));
        family
    }
}

/// The start and all that is reached from it along `links` (ends on cycles too).
pub(super) fn reached<'a>(start: impl IntoIterator<Item = &'a str>, links: &'a Links) -> HashSet<&'a str> {
    let mut found: HashSet<&'a str> = HashSet::new();
    let mut waiting: Vec<&'a str> = start.into_iter().collect();
    while let Some(id) = waiting.pop() {
        if found.insert(id) {
            waiting.extend(links.get(id).into_iter().flatten().map(String::as_str));
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::super::test_helpers::class_tree;
    use super::*;

    #[test]
    fn a_class_inherits_along_every_link_up_once() {
        let tree = class_tree(&[("bug", "task"), ("task", "work"), ("task", "dated"), ("work", "bug")]);
        assert_eq!(tree.lineage("bug"), HashSet::from(["bug", "task", "work", "dated"]), "a cycle ends");
        assert_eq!(tree.lineage("dated"), HashSet::from(["dated"]));
        assert_eq!(tree.lineage("unknown"), HashSet::from(["unknown"]));
    }

    #[test]
    fn the_nearest_wanted_class_is_the_first_met_on_the_way_up() {
        let tree = class_tree(&[("bug", "task"), ("task", "work"), ("task", "dated"), ("work", "bug")]);
        let nearest = |class_id: &str, wanted: &[&str]| tree.nearest(class_id, |id| wanted.contains(&id)).into_iter().map(str::to_string).collect::<Vec<_>>();
        assert_eq!(nearest("bug", &["bug", "work"]), ["bug"]);
        assert_eq!(nearest("bug", &["work", "dated"]), ["work", "dated"], "two at the same distance");
        assert!(nearest("dated", &["work"]).is_empty());
        assert!(nearest("bug", &["other"]).is_empty(), "a cycle ends");
    }

    #[test]
    fn the_family_of_classes_goes_up_and_down_but_not_to_siblings() {
        let tree = class_tree(&[("bug", "task"), ("task", "work"), ("meeting", "work")]);
        assert_eq!(tree.family(["task"]), HashSet::from(["bug", "task", "work"]));
        assert_eq!(tree.with_subclasses(["work"]), HashSet::from(["bug", "task", "work", "meeting"]));
    }
}
