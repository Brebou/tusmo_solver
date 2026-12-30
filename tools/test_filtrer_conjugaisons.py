#!/usr/bin/env python3

import unittest

from filtrer_conjugaisons import est_forme_finie


class TestFormesFinies(unittest.TestCase):
    def test_formes_verbales_non_ambigues(self):
        for mot in ["avaient", "etaient", "etiez", "parleront", "abaissaient", "parlassent"]:
            with self.subTest(mot=mot):
                self.assertTrue(est_forme_finie(mot))

    def test_homographes_non_verbaux_proteges(self):
        for mot in ["merguez", "chez", "assez", "nez", "fez", "opera", "operas", "brai", "trait", "different", "tasse", "passions"]:
            with self.subTest(mot=mot):
                self.assertFalse(est_forme_finie(mot))

    def test_autres_mots_conserves(self):
        for mot in ["maison", "cheval", "parler", "parlement"]:
            with self.subTest(mot=mot):
                self.assertFalse(est_forme_finie(mot))


if __name__ == "__main__":
    unittest.main()
