"""Tests of update_from_om.py: python -m unittest test_update_from_om (in maps-pipeline/)."""
import json
import os
import tempfile
import unittest

from update_from_om import COUNTRY_IDS, compare_types, full_list, leaves, prune, published_ids


class CompareTypesTest(unittest.TestCase):
    OURS = ["*building", "mapswithme", "*highway|primary", "highway|ford", "mapswithme"]

    def test_same_list(self):
        self.assertEqual(compare_types(self.OURS, list(self.OURS)), ([], []))

    def test_new_types_in_free_positions_are_readable(self):
        upstream = ["*building", "*amenity|shelter|bomb_shelter", "*highway|primary", "highway|ford", "*aerialway|goods"]
        self.assertEqual(compare_types(self.OURS, upstream), (["amenity|shelter|bomb_shelter", "aerialway|goods"], []))

    def test_removed_type_is_readable(self):
        upstream = ["*building", "mapswithme", "mapswithme", "highway|ford", "mapswithme"]
        self.assertEqual(compare_types(self.OURS, upstream), ([], []))

    def test_main_name_mark_does_not_matter(self):
        upstream = ["building", "mapswithme", "*highway|primary", "*highway|ford", "mapswithme"]
        self.assertEqual(compare_types(self.OURS, upstream), ([], []))

    def test_changed_meaning_is_a_conflict(self):
        upstream = ["*building", "mapswithme", "*highway|secondary", "highway|ford", "mapswithme"]
        self.assertEqual(compare_types(self.OURS, upstream), ([], ["line 3: highway|primary is now highway|secondary"]))

    def test_new_positions_at_the_end_are_a_conflict(self):
        upstream = self.OURS + ["*leisure|park"]
        self.assertEqual(compare_types(self.OURS, upstream), ([], ["line 6: new leisure|park"]))

    def test_blank_lines_and_windows_line_ends_are_ignored(self):
        upstream = [line + "\r" for line in self.OURS] + [""]
        self.assertEqual(compare_types(self.OURS, upstream), ([], []))


class CountriesTest(unittest.TestCase):
    TREE = {"id": "Countries", "g": [
        {"id": "World", "s": 1}, {"id": "WorldCoasts", "s": 1}, {"id": "Syria", "s": 1}, {"id": "Lebanon", "s": 1},
        {"id": "Iraq", "affiliations": ["Iraq"], "g": [{"id": "Iraq_North", "s": 1}, {"id": "Iraq_South", "s": 1}]},
        {"id": "Turkey", "g": [{"id": "Turkey_Aegean Region", "s": 1}, {"id": "Turkey_Mediterranean Region", "s": 1}]},
    ]}

    def test_country_list(self):
        self.assertEqual(COUNTRY_IDS[0], "Syria")
        self.assertIn("Turkey_Southeastern Anatolia Region", COUNTRY_IDS)
        self.assertNotIn("Turkey_Aegean Region", COUNTRY_IDS)

    def test_prune_keeps_groups_of_the_wanted_regions(self):
        tree = prune(self.TREE, {"Syria", "Iraq_North", "Turkey_Mediterranean Region"})
        self.assertEqual([c["id"] for c in tree["g"]], ["Syria", "Iraq", "Turkey"])
        self.assertEqual(tree["g"][1], {"id": "Iraq", "affiliations": ["Iraq"], "g": [{"id": "Iraq_North", "s": 1}]})
        self.assertEqual(tree["g"][2]["g"], [{"id": "Turkey_Mediterranean Region", "s": 1}])

    def test_full_list_keeps_every_map(self):
        tree = json.loads(full_list(dict(self.TREE, v=261110), 261222))
        self.assertEqual(tree["v"], 261222)
        self.assertEqual({leaf["id"] for leaf in leaves(tree)}, {leaf["id"] for leaf in leaves(self.TREE)})
        self.assertIn("Turkey_Aegean Region", {leaf["id"] for leaf in leaves(tree)})

    def test_published_ids(self):
        with tempfile.TemporaryDirectory() as out:
            self.assertEqual(published_ids(out), set())
            with open(os.path.join(out, "countries.json"), "w", encoding="utf-8") as f:
                json.dump(prune(self.TREE, {"World", "Syria", "Iraq_South"}), f)
            self.assertEqual(published_ids(out), {"World", "Syria", "Iraq_South"})


if __name__ == "__main__":
    unittest.main()
