"""Tests of the map/app type compatibility check: python -m unittest test_update_from_om (in maps-pipeline/)."""
import unittest

from update_from_om import compare_types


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


if __name__ == "__main__":
    unittest.main()
