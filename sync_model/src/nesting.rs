//! Which items may be under which, as their classes say. The app asks before it changes the tree, the server before it
//! applies a change.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::access::ClassTree;

/// The fields of a class that say it for its items: the classes their sub-items may have, and those of the items they
/// may be put under. Not there, or empty: any.
pub const SUB_ITEMS_FIELD: &str = "allow_sub_items_class_ids";
pub const PARENTS_FIELD: &str = "allow_parents_of_class_ids";

/// By class: the classes it allows.
pub type AllowedClasses = HashMap<String, Vec<String>>;

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct NestingRules {
    pub sub_items: AllowedClasses,
    pub parents: AllowedClasses,
}

/// Why an item may not be under another.
#[derive(Debug, PartialEq, Serialize)]
pub struct Breach {
    /// The field whose rule it breaks.
    pub field: &'static str,
    /// The classes that have the rule.
    pub of_class_ids: Vec<String>,
    pub allowed_class_ids: Vec<String>,
}

impl NestingRules {
    /// Why an item of `child` classes may not be under one of `parent` classes (None: it may). An item without a class is
    /// held to nothing; of a class and one it inherits from, both given, only the first counts.
    pub fn breach(&self, classes: &ClassTree, parent: &[String], child: &[String]) -> Option<Breach> {
        let (parent, child) = (&most_specific(classes, parent), &most_specific(classes, child));
        let of = |rules, field, whose: &[String], other: &[String]| {
            let rule = rule_of(rules, classes, whose)?;
            (!is_any_of(classes, other, &rule.allowed_class_ids)).then_some(Breach { field, ..rule })
        };
        of(&self.sub_items, SUB_ITEMS_FIELD, parent, child).or_else(|| of(&self.parents, PARENTS_FIELD, child, parent))
    }
}

/// The classes without those that others of them inherit from.
fn most_specific(classes: &ClassTree, class_ids: &[String]) -> Vec<String> {
    let inherits = |class_id: &str, above: &str| classes.lineage(class_id).contains(above);
    let is_implied = |class_id: &String| class_ids.iter().any(|other| inherits(other, class_id) && !inherits(class_id, other));
    class_ids.iter().filter(|class_id| !is_implied(class_id)).cloned().collect()
}

/// The rule an item of these classes is held to: of each class its own, else that of the nearest it inherits from. One
/// class without any allows everything.
fn rule_of(rules: &AllowedClasses, classes: &ClassTree, class_ids: &[String]) -> Option<Breach> {
    let is_set = |class_id: &str| rules.get(class_id).is_some_and(|allowed| !allowed.is_empty());
    let mut of_class_ids: Vec<String> = Vec::new();
    for class_id in class_ids {
        let nearest = classes.nearest(class_id, is_set);
        if nearest.is_empty() {
            return None;
        }
        of_class_ids.extend(nearest.into_iter().map(str::to_string));
    }
    if of_class_ids.is_empty() {
        return None;
    }
    let mut named = HashSet::new();
    of_class_ids.retain(|class_id| named.insert(class_id.clone()));
    let mut named = HashSet::new();
    let allowed_class_ids = of_class_ids.iter().flat_map(|class_id| &rules[class_id]).filter(|allowed| named.insert(*allowed)).cloned().collect();
    Some(Breach { field: "", of_class_ids, allowed_class_ids })
}

fn is_any_of(classes: &ClassTree, class_ids: &[String], allowed: &[String]) -> bool {
    class_ids.is_empty() || class_ids.iter().any(|class_id| {
        let lineage = classes.lineage(class_id);
        allowed.iter().any(|allowed| lineage.contains(allowed.as_str()))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn texts(texts: &[&str]) -> Vec<String> {
        texts.iter().map(|text| text.to_string()).collect()
    }

    fn allowed(rules: &[(&str, &[&str])]) -> AllowedClasses {
        rules.iter().map(|(class_id, allowed)| (class_id.to_string(), texts(allowed))).collect()
    }

    /// A bug is a task, a release is a milestone.
    fn classes() -> ClassTree {
        ClassTree::new([("bug", "task"), ("release", "milestone")].map(|(sub, above)| (sub.to_string(), above.to_string())))
    }

    fn field_broken(rules: &NestingRules, parent: &[&str], child: &[&str]) -> Option<&'static str> {
        rules.breach(&classes(), &texts(parent), &texts(child)).map(|breach| breach.field)
    }

    #[test]
    fn without_rules_anything_goes() {
        let rules = NestingRules { sub_items: allowed(&[("milestone", &[])]), ..Default::default() };
        assert_eq!(field_broken(&rules, &["milestone"], &["note"]), None, "an empty rule is none");
        assert_eq!(field_broken(&rules, &["note"], &["milestone"]), None);
    }

    #[test]
    fn a_class_says_what_may_be_under_its_items() {
        let rules = NestingRules { sub_items: allowed(&[("milestone", &["task"])]), ..Default::default() };
        assert_eq!(field_broken(&rules, &["milestone"], &["task"]), None);
        assert_eq!(field_broken(&rules, &["milestone"], &["bug"]), None, "a subclass of what is allowed");
        assert_eq!(field_broken(&rules, &["milestone"], &["note"]), Some(SUB_ITEMS_FIELD));
        assert_eq!(field_broken(&rules, &["release"], &["note"]), Some(SUB_ITEMS_FIELD), "a subclass is held to it too");
        assert_eq!(field_broken(&rules, &["task"], &["note"]), None);
    }

    #[test]
    fn a_class_says_under_what_its_items_may_be() {
        let rules = NestingRules { parents: allowed(&[("task", &["milestone"])]), ..Default::default() };
        assert_eq!(field_broken(&rules, &["release"], &["bug"]), None);
        assert_eq!(field_broken(&rules, &["note"], &["bug"]), Some(PARENTS_FIELD));
        assert_eq!(field_broken(&rules, &["note"], &["note"]), None);
    }

    #[test]
    fn the_nearest_rule_counts_not_those_above_it() {
        let rules = NestingRules { sub_items: allowed(&[("milestone", &["task"]), ("release", &["note"])]), ..Default::default() };
        assert_eq!(field_broken(&rules, &["release"], &["note"]), None);
        assert_eq!(field_broken(&rules, &["release"], &["task"]), Some(SUB_ITEMS_FIELD));
    }

    #[test]
    fn a_class_given_with_one_it_inherits_from_counts_alone() {
        let rules = NestingRules { sub_items: allowed(&[("release", &["task"])]), ..Default::default() };
        assert_eq!(field_broken(&rules, &["release", "milestone"], &["note"]), Some(SUB_ITEMS_FIELD), "as with the inherited classes listed too");
        assert_eq!(field_broken(&rules, &["milestone"], &["note"]), None);
        let circle = ClassTree::new([("a", "b"), ("b", "a")].map(|(sub, above)| (sub.to_string(), above.to_string())));
        assert_eq!(most_specific(&circle, &texts(&["a", "b"])).len(), 2, "neither goes when both inherit from each other");
    }

    #[test]
    fn several_classes_allow_what_any_of_them_does_and_no_class_is_held_to_nothing() {
        let rules = NestingRules { sub_items: allowed(&[("milestone", &["task"]), ("list", &["note"])]), parents: allowed(&[("task", &["milestone"])]) };
        assert_eq!(field_broken(&rules, &["milestone", "list"], &["note"]), None);
        assert_eq!(field_broken(&rules, &["milestone", "other"], &["note"]), None, "a class without a rule allows everything");
        assert_eq!(field_broken(&rules, &["milestone"], &["note", "task"]), None);
        assert_eq!(field_broken(&rules, &["milestone"], &[]), None);
        assert_eq!(field_broken(&rules, &[], &["task"]), None);
        let breach = rules.breach(&classes(), &texts(&["milestone", "list"]), &texts(&["event"])).unwrap();
        assert_eq!((breach.of_class_ids, breach.allowed_class_ids), (texts(&["milestone", "list"]), texts(&["task", "note"])));
    }
}
